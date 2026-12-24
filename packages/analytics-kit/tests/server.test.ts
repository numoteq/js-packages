import { createHash } from "node:crypto";

import { describe, expect, it, vi } from "@effect/vitest";
import { Duration, Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";
import { isbot } from "isbot";

import { clientIdOf, fromRequest, RequestContext } from "../src/server/context.js";
import type { Consent } from "../src/server/context.js";
import {
	createServerEvents,
	gcsOf,
	resolveServerEventsOptions,
	ServerEventRejected,
	ServerEvents,
	ServerEventUnavailable,
} from "../src/server/send.js";
import type { ServerEvent, ServerEventsSettings } from "../src/server/send.js";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

describe("clientIdOf", () => {
	it("takes the last two parts of _ga", () => {
		expect(clientIdOf("GA1.1.123456789.1700000000")).toBe("123456789.1700000000");
		expect(clientIdOf("GA1.2.111.222")).toBe("111.222");
	});

	it("needs a value that has an id in it", () => {
		expect(clientIdOf(undefined)).toBeUndefined();
		expect(clientIdOf("GA1.1")).toBeUndefined();
	});
});

const apiRequest = (headers: Record<string, string>) =>
	new Request("https://site.example/api/contact", { method: "POST", headers });

describe("fromRequest", () => {
	it("reads the identifiers, the address and the page off the request", () => {
		const context = fromRequest(
			apiRequest({
				cookie:
					"_ga=GA1.1.123.456; _ga_WSNXXNBYV7=GS1.1.1730000000.3.1.1730000300.0.0.0; " +
					"_fbp=fb.1.1730000000.1; _fbc=fb.1.1730000000.xyz; session=secret",
				"cf-connecting-ip": "203.0.113.9",
				"user-agent": "Mozilla/5.0",
				referer: "https://site.example/sluzby?utm_source=x",
			}),
			{ measurement: true },
		);

		expect(context).toEqual({
			clientId: "123.456",
			cookie:
				"_ga=GA1.1.123.456; _ga_WSNXXNBYV7=GS1.1.1730000000.3.1.1730000300.0.0.0; " +
				"_fbp=fb.1.1730000000.1; _fbc=fb.1.1730000000.xyz",
			ip: "203.0.113.9",
			userAgent: "Mozilla/5.0",
			pageLocation: "https://site.example/sluzby?utm_source=x",
			fbp: "fb.1.1730000000.1",
			fbc: "fb.1.1730000000.xyz",
			consent: { measurement: true },
		});
	});

	it("builds _fbc from fbclid when the cookie is not there yet", () => {
		const context = fromRequest(apiRequest({ referer: "https://site.example/?fbclid=abc123" }));

		expect(context.fbc?.startsWith("fb.1.")).toBe(true);
		expect(context.fbc?.endsWith(".abc123")).toBe(true);
		expect(context.fbp).toBeUndefined();
	});

	it("falls back to x-forwarded-for and survives a broken referer", () => {
		const context = fromRequest(
			apiRequest({ "x-forwarded-for": "198.51.100.1, 10.0.0.1", referer: "not a url" }),
		);

		expect(context.ip).toBe("198.51.100.1");
		expect(context.pageLocation).toBe("not a url");
		expect(context.clientId).toBeUndefined();
		expect(context.consent).toEqual({});
	});
});

describe("gcsOf", () => {
	it("maps marketing to ad storage and measurement to analytics storage", () => {
		expect(gcsOf({})).toBe("G100");
		expect(gcsOf({ measurement: true })).toBe("G101");
		expect(gcsOf({ marketing: true })).toBe("G110");
		expect(gcsOf({ marketing: true, measurement: true })).toBe("G111");
	});
});

interface Call {
	readonly path: string;
	readonly headers: Headers;
	body: string;
}

/** A fake sGTM: records every call and answers with `respond`, or hangs when it returns "hang". */
function upstream(respond: (call: Call) => Response | "hang") {
	const calls: Call[] = [];
	const binding = {
		fetch: (request: Request): Promise<Response> => {
			const url = new URL(request.url);
			const call = { path: `${url.pathname}${url.search}`, headers: request.headers, body: "" };
			calls.push(call);
			return new Promise<Response>((resolve) => {
				void request.text().then((body) => {
					call.body = body;
					const result = respond(call);
					if (result !== "hang") resolve(result);
				});
			});
		},
	};
	return { calls, binding };
}

const settings = (
	fake: ReturnType<typeof upstream>,
	overrides: Partial<ServerEventsSettings> = {},
): ServerEventsSettings => ({
	target: fake.binding,
	path: "/data",
	timeout: Duration.seconds(5),
	...overrides,
});

const COOKIES =
	"_ga=GA1.1.123.456; _ga_WSNXXNBYV7=GS1.1.1730000000.3.1.1730000300.0.0.0; _fbp=fb.1.1.1";

const CONTEXT = RequestContext.fromRequest(
	new Request("https://site.example/api/contact", {
		method: "POST",
		headers: {
			cookie: `${COOKIES}; session=secret`,
			"cf-connecting-ip": "203.0.113.9",
			"user-agent": "Mozilla/5.0",
			referer: "https://site.example/sluzby",
		},
	}),
	{ measurement: true, marketing: true },
);

const LEAD: ServerEvent = {
	name: "generate_lead",
	params: { form_id: "contact", value: 1000, currency: "CZK" },
	user: { email: " Test@Example.com ", phone: "+420 777 123 456" },
};

const run = (
	fake: ReturnType<typeof upstream>,
	event: ServerEvent,
	context = CONTEXT,
	overrides: Partial<ServerEventsSettings> = {},
) =>
	Effect.provide(
		ServerEvents.use((events) => events.send(context, event)),
		ServerEvents.layer(settings(fake, overrides)),
	);

describe("send", () => {
	it.effect("posts a Data Client hit with enrichment and hashed user data", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));

			yield* run(fake, LEAD);

			expect(fake.calls).toHaveLength(1);
			const [call] = fake.calls;
			expect(call!.path).toBe("/data");
			expect(call!.headers.get("x-forwarded-for")).toBe("203.0.113.9");
			expect(call!.headers.get("user-agent")).toBe("Mozilla/5.0");
			expect(call!.headers.get("cookie")).toBe(COOKIES);
			expect(call!.headers.get("x-ga-gcs")).toBe("G111");

			const body = JSON.parse(call!.body);
			expect(body).toMatchObject({
				event_name: "generate_lead",
				client_id: "123.456",
				ip_override: "203.0.113.9",
				user_agent: "Mozilla/5.0",
				page_location: "https://site.example/sluzby",
				"x-ga-gcs": "G111",
				form_id: "contact",
				value: 1000,
				currency: "CZK",
				_fbp: "fb.1.1.1",
			});
			expect(body["_fbc"]).toBeUndefined();
			expect(body.user_data).toEqual({
				sha256_email_address: sha256("test@example.com"),
				sha256_phone_number: sha256("+420777123456"),
			});
			// Meta hashes the same number without the plus sign.
			expect(body.meta_ph).toBe(sha256("420777123456"));
			// Measurement Protocol only fields must be gone.
			expect(body.consent).toBeUndefined();
			expect(body.events).toBeUndefined();
			expect(body.timestamp_micros).toBeUndefined();
			expect(call!.body).not.toContain("test@example.com");
			expect(call!.body).not.toContain("777 123 456");
		}),
	);

	it.effect("hashes a phone only in the international format", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const phones = ["+420 777 123 456", "00420777123456", "777 123 456", "+", ""];

			for (const phone of phones) yield* run(fake, { name: "generate_lead", user: { phone } });

			const bodies = fake.calls.map((call) => JSON.parse(call.body));
			for (const body of bodies.slice(0, 2)) {
				expect(body.user_data).toEqual({ sha256_phone_number: sha256("+420777123456") });
				expect(body.meta_ph).toBe(sha256("420777123456"));
			}
			for (const body of bodies.slice(2)) {
				expect(body.user_data).toBeUndefined();
				expect(body.meta_ph).toBeUndefined();
			}
		}),
	);

	it.effect("generates a client id when the visitor has no _ga cookie", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const context = fromRequest(new Request("https://site.example/api/contact"));

			yield* run(fake, LEAD, context);

			const body = JSON.parse(fake.calls[0]!.body);
			expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
			expect(body.page_location).toBeUndefined();
			expect(body.session_id).toBeUndefined();
			expect(body["x-ga-gcs"]).toBe("G100");
			expect(fake.calls[0]!.path).toBe("/data");
		}),
	);

	it.effect("names itself in a User-Agent Umami keeps when no browser caused the event", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const agents = [undefined, "", "node", "undici", "Bun/1.3.0", "Cloudflare-Workers"];

			for (const agent of agents) {
				const headers: Record<string, string> = agent === undefined ? {} : { "user-agent": agent };
				yield* run(fake, LEAD, fromRequest(apiRequest(headers)));
			}

			for (const call of fake.calls) {
				const agent = call.headers.get("user-agent")!;
				expect(agent).toContain("numoteq-analytics-kit");
				expect(isbot(agent)).toBe(false);
				expect(JSON.parse(call.body).user_agent).toBe(agent);
			}
			expect(fake.calls).toHaveLength(agents.length);
		}),
	);

	it.effect("lets the event override the page location", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));

			yield* run(fake, { ...LEAD, pageLocation: "https://site.example/diky" });

			const body = JSON.parse(fake.calls[0]!.body);
			expect(body.page_location).toBe("https://site.example/diky");
		}),
	);

	it.effect("fails with the status when sGTM refuses the hit", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response("bad client", { status: 400 }));

			const error = yield* Effect.flip(run(fake, LEAD));

			expect(error).toBeInstanceOf(ServerEventRejected);
			expect((error as ServerEventRejected).status).toBe(400);
			expect((error as ServerEventRejected).detail).toBe("bad client");
			expect(fake.calls).toHaveLength(1);
		}),
	);

	it.effect("times out with ServerEventUnavailable and does not retry", () =>
		Effect.gen(function* () {
			const fake = upstream(() => "hang");
			const fiber = yield* Effect.forkChild(Effect.flip(run(fake, { name: "generate_lead" })));
			yield* TestClock.adjust("5 seconds");
			const error = yield* Fiber.join(fiber);

			expect(error).toBeInstanceOf(ServerEventUnavailable);
			expect((error as ServerEventUnavailable).reason).toBe("timeout");
			expect(fake.calls).toHaveLength(1);
		}),
	);

	it.effect("sends the whole event with the denied consent, but no cookie identifier", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const context = RequestContext.fromRequest(
				new Request("https://site.example/api/contact", {
					headers: {
						cookie: COOKIES,
						"cf-connecting-ip": "203.0.113.9",
						"user-agent": "Mozilla/5.0",
						referer: "https://site.example/sluzby",
					},
				}),
				{},
			);

			yield* run(
				fake,
				{ ...LEAD, params: { ...LEAD.params, submission_id: "01KD8Z3V7Q0M5T9XW2B4C6D8EF" } },
				context,
			);

			const body = JSON.parse(fake.calls[0]!.body);
			// sGTM decides by `x-ga-gcs` who gets these.
			expect(body.submission_id).toBe("01KD8Z3V7Q0M5T9XW2B4C6D8EF");
			expect(body.form_id).toBe("contact");
			expect(body.user_data).toEqual({
				sha256_email_address: sha256("test@example.com"),
				sha256_phone_number: sha256("+420777123456"),
			});
			expect(body.meta_ph).toBe(sha256("420777123456"));
			expect(fake.calls[0]!.body).not.toContain("test@example.com");
			expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
			expect(body["_fbp"]).toBeUndefined();
			expect(body["_fbc"]).toBeUndefined();
			// The open part of the hit still describes the visitor and the visit.
			expect(body.ip_override).toBe("203.0.113.9");
			expect(body.user_agent).toBe("Mozilla/5.0");
			expect(body.page_location).toBe("https://site.example/sluzby");
			expect(body["x-ga-gcs"]).toBe("G100");
			expect(fake.calls[0]!.headers.has("cookie")).toBe(false);
			expect(fake.calls[0]!.headers.get("x-ga-gcs")).toBe("G100");
		}),
	);

	it.effect("keeps the GA identifiers and drops the Meta ones without marketing consent", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const context = RequestContext.fromRequest(
				new Request("https://site.example/api/contact", {
					headers: {
						cookie: COOKIES,
					},
				}),
				{ measurement: true },
			);

			yield* run(fake, LEAD, context);

			const body = JSON.parse(fake.calls[0]!.body);
			expect(body.client_id).toBe("123.456");
			expect(fake.calls[0]!.headers.get("cookie")).toBe(
				"_ga=GA1.1.123.456; _ga_WSNXXNBYV7=GS1.1.1730000000.3.1.1730000300.0.0.0",
			);
			expect(body["_fbp"]).toBeUndefined();
			expect(body.user_data.sha256_email_address).toBe(sha256("test@example.com"));
			expect(body["x-ga-gcs"]).toBe("G101");
		}),
	);

	it.effect("sends both Meta cookies and no GA identifier with marketing consent only", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const context = RequestContext.fromRequest(
				new Request("https://site.example/api/contact", {
					headers: { cookie: `${COOKIES}; _fbc=fb.1.1730000000.abc` },
				}),
				{ marketing: true },
			);

			yield* run(fake, LEAD, context);

			const body = JSON.parse(fake.calls[0]!.body);
			expect(body["_fbp"]).toBe("fb.1.1.1");
			expect(body["_fbc"]).toBe("fb.1.1730000000.abc");
			expect(body["x-ga-gcs"]).toBe("G110");
			expect(fake.calls[0]!.headers.get("cookie")).toContain("_fbc=fb.1.1730000000.abc");
			// Marketing consent alone is not analytics storage: the `_ga` id stays unused.
			expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
		}),
	);

	it.effect("does not let the event params smuggle an identifier or consent", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const context = RequestContext.fromRequest(
				new Request("https://site.example/api/contact"),
				{},
			);

			yield* run(
				fake,
				{
					name: "generate_lead",
					params: {
						form_id: "contact",
						session_id: "999",
						client_id: "forged",
						user_data: { email_address: "jan@example.com" },
						meta_ph: "420777123456",
						_fbp: "fb.1.1.1",
						_fbc: "fb.1.1.2",
						ip_override: "198.51.100.7",
						user_agent: "forged-agent",
						"x-ga-gcs": "G111",
					},
				},
				context,
			);

			const body = JSON.parse(fake.calls[0]!.body);
			expect(body).toMatchObject({ event_name: "generate_lead", form_id: "contact" });
			expect(body.session_id).toBeUndefined();
			expect(body.client_id).toMatch(/^[0-9a-f-]{36}$/);
			expect(body.user_data).toBeUndefined();
			expect(body.meta_ph).toBeUndefined();
			expect(body["_fbp"]).toBeUndefined();
			expect(body["_fbc"]).toBeUndefined();
			expect(body.ip_override).toBeUndefined();
			expect(body.user_agent).not.toBe("forged-agent");
			expect(body["x-ga-gcs"]).toBe("G100");
		}),
	);

	it.effect("times out while sGTM withholds the body of a refusal", () =>
		Effect.gen(function* () {
			const fake = upstream(
				() => new Response(new ReadableStream({ start() {} }), { status: 500 }),
			);
			const fiber = yield* Effect.forkChild(Effect.flip(run(fake, { name: "generate_lead" })));
			yield* TestClock.adjust("5 seconds");
			const error = yield* Fiber.join(fiber);

			expect(error).toBeInstanceOf(ServerEventUnavailable);
			expect((error as ServerEventUnavailable).reason).toBe("timeout");
		}),
	);

	it.effect("turns a connection failure into ServerEventUnavailable", () =>
		Effect.gen(function* () {
			const fake = {
				calls: [] as Call[],
				binding: {
					fetch: () => Promise.reject(new Error("connection reset")),
				},
			};

			const error = yield* Effect.flip(run(fake, LEAD));

			expect(error).toBeInstanceOf(ServerEventUnavailable);
			expect((error as ServerEventUnavailable).reason).toBe("sgtm fetch failed");
		}),
	);
});

describe("resolveServerEventsOptions", () => {
	it("rejects a path without a single leading /", () => {
		const binding = { fetch: async () => new Response(null, { status: 204 }) };

		for (const options of [
			{ upstream: binding, path: "data" },
			{ upstream: binding, path: "//evil.example/x" },
		]) {
			const resolved = resolveServerEventsOptions(options);
			expect(Result.isFailure(resolved)).toBe(true);
		}
	});

	it("uses the default path and needs an upstream", () => {
		expect(Result.isFailure(resolveServerEventsOptions({}))).toBe(true);

		const binding = upstream(() => new Response(null, { status: 204 })).binding;
		const resolved = resolveServerEventsOptions({ upstream: binding });
		if (Result.isFailure(resolved)) throw new Error(resolved.failure);
		expect(resolved.success.path).toBe("/data");
		expect(resolved.success.timeout).toEqual(Duration.seconds(5));
	});
});

describe("createServerEvents", () => {
	it.effect("logs why and drops events without an upstream", () =>
		Effect.gen(function* () {
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const client = createServerEvents({});

			yield* Effect.promise(() => client.send(new Request("https://site.example/"), LEAD));

			expect(log).toHaveBeenCalledTimes(1);
			expect(String(log.mock.calls[0]![0])).toContain("analytics server events disabled");
			log.mockRestore();
		}),
	);

	it.effect("sends with the consent of the call", () =>
		Effect.gen(function* () {
			const fake = upstream(() => new Response(null, { status: 204 }));
			const client = createServerEvents({
				upstream: fake.binding,
			});
			const consent: Consent = { measurement: true };

			yield* Effect.promise(() =>
				client.send(
					new Request("https://site.example/api/contact", {
						headers: { cookie: "_ga=GA1.1.1.2" },
					}),
					{ name: "generate_lead" },
					consent,
				),
			);

			expect(fake.calls).toHaveLength(1);
			expect(fake.calls[0]!.path).toBe("/data");
		}),
	);

	it.effect("logs every rejected event in one line, without what sGTM said about it", () =>
		Effect.gen(function* () {
			const log = vi.spyOn(console, "log").mockImplementation(() => {});
			const fake = upstream(() => new Response("cannot send jan@example.com", { status: 500 }));
			const client = createServerEvents({ upstream: fake.binding });

			for (let index = 0; index < 2; index += 1) {
				yield* Effect.promise(() => client.send(new Request("https://site.example/"), LEAD));
			}

			expect(fake.calls).toHaveLength(2);
			expect(log).toHaveBeenCalledTimes(2);
			const line = String(log.mock.calls[0]![0]);
			expect(JSON.parse(line)).toMatchObject({
				message: "analytics server event dropped",
				annotations: { path: "event", event: LEAD.name, status: 500 },
			});
			expect(line).not.toContain("jan@example.com");
			log.mockRestore();
		}),
	);
});
