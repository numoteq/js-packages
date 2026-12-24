import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";

import { encodeToken } from "../src/codec.js";
import { createAnalytics, createProxyHandler } from "../src/index.js";
import { encodedPrefix, loaderPath } from "../src/paths.js";

const origin = "https://site.example";
const loader = `${origin}${loaderPath("site.example")}`;
const encoded = (plain: string) =>
	`${origin}${encodedPrefix("site.example")}${encodeToken(plain, crypto.getRandomValues(new Uint8Array(4)))}`;
const GTM_ID = "GTM-NTQ37T97";

const script = () => new Response("var a=1;", { headers: { "content-type": "text/javascript" } });

const sgtm = {
	fetch: async (request: Request): Promise<Response> =>
		new URL(request.url).pathname === "/gtm.js" ? script() : new Response(null, { status: 204 }),
};

/** The gateway is a public host; the tests answer it locally and record what was asked. */
let gatewayCalls: string[] = [];
beforeEach(() => {
	gatewayCalls = [];
	vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		gatewayCalls.push(`${url.href}`);
		return script();
	});
});
afterEach(() => {
	vi.unstubAllGlobals();
});

describe("createProxyHandler", () => {
	it("answers the loader and leaves other requests to the site", async () => {
		const handler = createProxyHandler({ gtmId: GTM_ID, sgtm });

		const response = await handler(new Request(loader));

		expect(await response!.text()).toContain("var a=1;");
		expect(await handler(new Request(`${origin}/blog`))).toBeNull();
	});

	it("routes gateway requests through the google base URL override", async () => {
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm,
			google: "http://localhost:4002/google",
		});

		const loaderResponse = await handler(new Request(loader));
		expect(loaderResponse!.status).toBe(200);
		expect(await loaderResponse!.text()).toContain("var a=1;");

		const gtgResponse = await handler(
			new Request(encoded("/_gtg/gs/ccm/collect?en=page_view&tid=AW-1")),
		);
		expect(gtgResponse!.status).toBe(200);

		expect(gatewayCalls).toEqual([
			`http://localhost:4002/google/gtm-ntq37t97.fps.goog/_gtg/gtm.js?id=${GTM_ID}`,
			"http://localhost:4002/google/gtm-ntq37t97.fps.goog/_gtg/gs/ccm/collect?en=page_view&tid=AW-1",
		]);
	});

	it("routes gateway requests through a google binding override", async () => {
		const calls: string[] = [];
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm,
			google: {
				fetch: async (request) => {
					calls.push(request.url);
					return script();
				},
			},
		});

		expect((await handler(new Request(loader)))!.status).toBe(200);
		expect((await handler(new Request(encoded("/_gtg/gs/ccm/collect?en=view"))))!.status).toBe(200);
		expect(calls).toEqual([
			`http://analytics.internal/gtm-ntq37t97.fps.goog/_gtg/gtm.js?id=${GTM_ID}`,
			"http://analytics.internal/gtm-ntq37t97.fps.goog/_gtg/gs/ccm/collect?en=view",
		]);
		expect(gatewayCalls).toEqual([]);
	});

	it("warns at startup and fails closed with 502 when google override is invalid", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm,
			google: "not-a-url",
		});

		expect((await handler(new Request(loader)))!.status).toBe(502);
		expect((await handler(new Request(encoded("/_gtg/gs/ccm/collect"))))!.status).toBe(502);
		expect(gatewayCalls).toEqual([]);
		expect(log).toHaveBeenCalledTimes(3);
		expect(String(log.mock.calls[0]![0])).toContain("google is invalid");
		expect(String(log.mock.calls[1]![0])).toContain("google upstream is invalid");
		expect(String(log.mock.calls[2]![0])).toContain("google upstream is invalid");
		log.mockRestore();
	});

	it("turns itself off, logs why once and still answers every route safely", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const handler = createProxyHandler({});

		const response = await handler(new Request(loader));
		await handler(new Request(loader));

		expect(await response!.text()).toBe("");
		expect(response!.headers.get("cache-control")).toBe("no-store");
		expect(log).toHaveBeenCalledTimes(1);
		expect(JSON.parse(String(log.mock.calls[0]![0]))).toMatchObject({ level: "WARN" });
		expect(String(log.mock.calls[0]![0])).toContain("gtmId");
		expect((await handler(new Request(`${origin}/_sgtm/g/collect`)))!.status).toBe(404);
		expect(
			(await handler(new Request(`${origin}${encodedPrefix("site.example")}garbage`)))!.status,
		).toBe(400);
		log.mockRestore();
	});

	it("answers an aborted request with an empty response and no upstream call", async () => {
		const handler = createProxyHandler({ gtmId: GTM_ID, sgtm });
		const controller = new AbortController();
		controller.abort();

		const aborted = await handler(new Request(loader, { signal: controller.signal }));
		const alive = await handler(new Request(loader));

		expect(aborted!.status).toBe(204);
		expect(alive!.status).toBe(200);
		expect(gatewayCalls).toEqual([`https://gtm-ntq37t97.fps.goog/_gtg/gtm.js?id=${GTM_ID}`]);
	});
});

describe("what reaches Google", () => {
	let sentToGoogle: Request[] = [];
	const google = {
		fetch: async (request: Request) => {
			sentToGoogle.push(request);
			return script();
		},
	};
	beforeEach(() => {
		sentToGoogle = [];
	});

	const visitor = {
		"cf-connecting-ip": "203.0.113.9",
		"cf-ipcountry": "CZ",
		"x-real-ip": "203.0.113.9",
		cookie: "_ga=1; _gcl_au=2; _fbp=3",
		referer: `${origin}/dekujeme?email=jan@example.com`,
		"user-agent": "Mozilla/5.0",
	};

	it("stops a hit without ad consent, in the query or in the body, and expires its cookies", async () => {
		const handler = createProxyHandler({ gtmId: GTM_ID, sgtm, google });
		const post = (body: string) => ({ method: "POST", body, headers: visitor });

		const denied = [
			new Request(encoded("/_gtg/gs/ccm/collect?tid=AW-1&gcs=G100"), { headers: visitor }),
			new Request(encoded("/_gtg/gs/pagead/conversion/1/?gcs=G101"), { headers: visitor }),
			new Request(encoded("/_gtg/gs/ccm/collect?tid=AW-1"), post("en=page_view&gcs=G100")),
		];
		const responses = await Promise.all(denied.map((request) => handler(request)));
		for (const response of responses as Response[]) {
			expect(response.status).toBe(204);
			expect(response.headers.getSetCookie().join()).toContain("_gcl_au=;");
		}
		expect(sentToGoogle).toEqual([]);

		await handler(new Request(encoded("/_gtg/as/p/c/1/?gcs=G111"), { headers: visitor }));
		expect(sentToGoogle[0]!.headers.get("cookie")).toBe("_ga=1; _gcl_au=2; _fbp=3");
		expect(sentToGoogle[0]!.headers.get("x-forwarded-for")).toBe("203.0.113.9");
	});

	it("still sends sGTM every hit whole, whatever its consent", async () => {
		const hits: Request[] = [];
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					hits.push(request);
					return new Response(null, { status: 204 });
				},
			},
			google,
		});

		await handler(new Request(encoded("/_sgtm/g/collect?v=2&gcs=G100"), { headers: visitor }));

		expect(new URL(hits[0]!.url).search).toBe("?v=2&gcs=G100");
		expect(hits[0]!.headers.get("cookie")).toBe("_ga=1; _gcl_au=2; _fbp=3");
		expect(hits[0]!.headers.get("x-forwarded-for")).toBe("203.0.113.9");
	});

	it("tells nothing about the visitor in a request for a script", async () => {
		const handler = createProxyHandler({ gtmId: GTM_ID, sgtm, google });

		await handler(new Request(loader, { headers: visitor }));
		await handler(new Request(encoded("/_gtg/gtag/js?id=G-X"), { headers: visitor }));

		expect(sentToGoogle).toHaveLength(2);
		for (const request of sentToGoogle) {
			expect(Object.fromEntries(request.headers)).toEqual({
				"user-agent": "Mozilla/5.0",
				"x-forwarded-country": "CZ",
			});
		}
	});
});

describe("loader cache", () => {
	it("gives the browser 5 minutes on a cache hit too, not the zone's Browser Cache TTL", async () => {
		const entries = new Map<string, Response>();
		vi.stubGlobal("caches", {
			default: {
				put: async (key: string, response: Response) => void entries.set(key, response),
				match: async (key: string) => {
					const hit = entries.get(key)?.clone();
					hit?.headers.set("cache-control", "public, max-age=14400");
					return hit;
				},
			},
		});
		const handler = createProxyHandler({ gtmId: GTM_ID, sgtm });

		const answers = [await handler(new Request(loader)), await handler(new Request(loader))];

		expect(gatewayCalls).toHaveLength(1);
		expect(answers.map((answer) => answer!.headers.get("cache-control"))).toEqual([
			"public, max-age=300",
			"public, max-age=300",
		]);
		expect(await answers[1]!.text()).toContain("var a=1;");
	});
});

describe("a visitor who leaves", () => {
	it("still has the hit delivered, in waitUntil", async () => {
		let delivered = 0;
		const controller = new AbortController();
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					controller.abort();
					await new Promise((resolve) => setTimeout(resolve, 5));
					if (!request.signal.aborted) delivered += 1;
					return new Response(null, { status: 204 });
				},
			},
		});
		const background: Promise<unknown>[] = [];
		const context = { waitUntil: (promise: Promise<unknown>) => void background.push(promise) };
		const hit = () => new Request(encoded("/_sgtm/g/collect?v=2"), { signal: controller.signal });

		await handler(hit(), context);
		await handler(hit(), context);

		expect(delivered).toBe(2);
		expect(background).toHaveLength(2);
	});
});

describe("upstream failures", () => {
	it("logs one structured line per path and status, without visitor data", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					if (request.url.includes("en=boom")) throw new Error(`cannot reach ${request.url}`);
					return new Response(null, { status: 500 });
				},
			},
			google: { fetch: async () => new Response(null, { status: 404 }) },
		});
		const hit = (event: string) =>
			handler(
				new Request(encoded(`/_sgtm/g/collect?v=2&cid=123.456&en=${event}`), {
					headers: { "cf-connecting-ip": "203.0.113.9" },
				}),
			);

		await Promise.all(Array.from({ length: 5 }, () => hit("page_view")));
		await hit("boom");
		await handler(new Request(loader));

		const lines = log.mock.calls.map(([line]) => JSON.parse(String(line)));
		log.mockRestore();
		expect(
			lines.map(({ message, annotations }) => [message, annotations.path, annotations.status]),
		).toEqual([
			["analytics upstream failed", "sgtm", 500],
			["analytics upstream failed", "sgtm", "unreachable"],
			["analytics upstream failed", "loader", 404],
		]);
		for (const { annotations } of lines) expect(annotations.durationMs).toBeTypeOf("number");
		expect(JSON.stringify(lines)).not.toMatch(/123\.456|203\.0\.113\.9|en=/);
	});
});

const pineHit = () =>
	new Request(
		`https://pine.plzen.eu${encodedPrefix("pine.plzen.eu")}${encodeToken("/_sgtm/g/collect?gcs=G100", new Uint8Array(4))}`,
		{ headers: { cookie: "_ga=1; _ga_6VJM9RBR3J=2" } },
	);
const expiredOnParent = (response: Response | null) =>
	response!.headers.getSetCookie().filter((cookie) => cookie.endsWith("Domain=plzen.eu"));

describe("cookieScope", () => {
	it("expires only the site's own names on the parent domain", async () => {
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm,
			cookieScope: { domain: "pine.plzen.eu", ownOnParent: ["_ga_6VJM9RBR3J"] },
		});
		const [cookie, ...others] = expiredOnParent(await handler(pineHit()));
		expect(cookie).toContain("_ga_6VJM9RBR3J=;");
		expect(others).toEqual([]);
	});

	it("refuses a shared name, says so, and leaves the parent domain alone", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const handler = createProxyHandler({
			gtmId: GTM_ID,
			sgtm,
			cookieScope: { domain: "pine.plzen.eu", ownOnParent: ["_ga"] },
		});
		expect(expiredOnParent(await handler(pineHit()))).toEqual([]);
		expect(String(log.mock.calls[0]![0])).toContain("cookieScope is invalid");
		log.mockRestore();
	});
});

describe("createAnalytics", () => {
	it("serves the proxy and sends server events from the same client", async () => {
		const calls: string[] = [];
		const client = createAnalytics({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					calls.push(new URL(request.url).pathname);
					return new URL(request.url).pathname === "/gtm.js"
						? script()
						: new Response(null, { status: 204 });
				},
			},
		});

		expect(await client.handle(new Request(`${origin}/blog`))).toBeNull();
		await client.send(
			new Request(`${origin}/api/lead`),
			{ name: "generate_lead" },
			{ measurement: true },
		);

		expect(calls).toEqual(["/data"]);
	});

	it("passes the session cookies on to sGTM instead of reading them", async () => {
		let sent: Request | undefined;
		const client = createAnalytics({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					sent = request;
					return new Response(null, { status: 204 });
				},
			},
		});

		await client.send(
			new Request(`${origin}/api/lead`, {
				headers: {
					cookie:
						"_ga_OTHER=GS1.1.111.1.0.111.0.0.0; " +
						"_ga_WSNXXNBYV7=GS1.1.1730000000.3.1.1730000300.0.0.0",
				},
			}),
			{ name: "generate_lead" },
			{ measurement: true },
		);

		expect(sent?.headers.get("cookie")).toBe(
			"_ga_OTHER=GS1.1.111.1.0.111.0.0.0; _ga_WSNXXNBYV7=GS1.1.1730000000.3.1.1730000300.0.0.0",
		);
		expect(JSON.parse(await sent!.text()).session_id).toBeUndefined();
	});

	it("turns a broken server events setting into a logged no-op", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const calls: string[] = [];
		const client = createAnalytics({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					calls.push(new URL(request.url).pathname);
					return script();
				},
			},
			serverEvents: { path: "data" },
		});

		await client.send(new Request(`${origin}/api/lead`), { name: "generate_lead" });

		expect(calls).toEqual([]);
		expect(String(log.mock.calls[0]?.[0])).toContain("path");
		log.mockRestore();
	});

	it("drops events without touching the network when server events are off", async () => {
		const calls: string[] = [];
		const client = createAnalytics({
			gtmId: GTM_ID,
			sgtm: {
				fetch: async (request) => {
					calls.push(new URL(request.url).pathname);
					return script();
				},
			},
			serverEvents: false,
		});

		await client.send(new Request(`${origin}/api/lead`), { name: "generate_lead" });

		expect(calls).toEqual([]);
	});
});
