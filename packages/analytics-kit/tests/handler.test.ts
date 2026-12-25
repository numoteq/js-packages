import { afterEach, describe, expect, it, vi } from "@effect/vitest";
import { Effect, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";

import { encodeToken } from "../src/codec.js";
import { type AnalyticsOptions, ProxyConfig, resolveOptions } from "../src/config.js";
import { FailureLog } from "../src/failures.js";
import { Gateway, handle, ResponseCache, routeOf, Sgtm } from "../src/handler.js";
import { encodedPrefix, loaderPath } from "../src/paths.js";

const origin = "https://site.example";
const loader = loaderPath("site.example");
const encodedPath = encodedPrefix("site.example");
const GTM_ID = "GTM-NTQ37T97";

const CONTAINER =
	'var h="https://www.googletagmanager.com/gtag/js";var b={"21":"www.googletagmanager.com"};';

interface Call {
	readonly host: string;
	readonly path: string;
	readonly request: Request;
}

/** A fake upstream: records every call and answers with `respond`, or hangs when it returns "hang". */
function upstream(respond: (call: Call) => Response | "hang") {
	const calls: Call[] = [];
	const binding = {
		fetch: (request: Request): Promise<Response> => {
			const url = new URL(request.url);
			const call = { host: url.host, path: `${url.pathname}${url.search}`, request };
			calls.push(call);
			const result = respond(call);
			return result === "hang" ? new Promise<Response>(() => {}) : Promise.resolve(result);
		},
	};
	return { calls, binding };
}

type Fake = ReturnType<typeof upstream>;

/** The gateway service answered by a fake, which sees the gateway host in the request URL. */
const gatewayLayer = (fake: Fake | undefined) =>
	Layer.succeed(Gateway, {
		fetch: (host, path, init) =>
			fake === undefined
				? Effect.die("no gateway in this test")
				: Effect.promise(() => fake.binding.fetch(new Request(`https://${host}${path}`, init))),
	});

function memoryCache() {
	const entries = new Map<string, Response>();
	const layer = Layer.succeed(ResponseCache, {
		get: (key) => Effect.sync(() => Option.fromNullishOr(entries.get(key)?.clone())),
		put: (key, response) => Effect.sync(() => void entries.set(key, response)),
	});
	return { entries, layer };
}

const script = (body = CONTAINER, headers: Record<string, string> = {}) =>
	new Response(body, { headers: { "content-type": "application/javascript", ...headers } });

const page = (status = 200) =>
	new Response("<script>alert(1)</script>", {
		status,
		headers: { "content-type": "text/html; charset=utf-8" },
	});

interface Setup {
	readonly gtmId?: string | undefined;
	readonly sgtm?: Fake;
	/** Defaults to the sGTM fake, so one fake records the calls of both upstreams. */
	readonly gateway?: Fake;
	readonly cache?: ReturnType<typeof memoryCache>;
	readonly cookieScope?: AnalyticsOptions["cookieScope"];
}

/** Runs `handle` with the same services `createProxyHandler` assembles on a Worker. */
const runWith = (request: Request, setup: Setup) => {
	const options: AnalyticsOptions = {
		gtmId: setup.gtmId,
		sgtm: setup.sgtm?.binding,
		cookieScope: setup.cookieScope,
	};
	const resolved = resolveOptions(options);
	const cache = setup.cache ?? memoryCache();
	return handle(request).pipe(
		Effect.provide(
			Layer.mergeAll(
				ProxyConfig.layer(resolved),
				Sgtm.layer(resolved.sgtm),
				gatewayLayer(setup.gateway ?? setup.sgtm),
				cache.layer,
				FailureLog.layer,
			),
		),
	);
};

const run = (request: Request, sgtm?: Fake, cache = memoryCache()) =>
	runWith(request, { gtmId: GTM_ID, sgtm, cache });

const encoded = (plain: string) =>
	`${origin}${encodedPath}${encodeToken(plain, crypto.getRandomValues(new Uint8Array(4)))}`;

const status = (response: Option.Option<Response>) => Option.getOrThrow(response).status;

const setCookies = (response: Option.Option<Response>) =>
	Option.getOrThrow(response).headers.getSetCookie();

/** The `Set-Cookie` value the cleanup appends for `name`. */
const expiring = (name: string, domain?: string) =>
	`${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${
		domain === undefined ? "" : `; Domain=${domain}`
	}`;

describe("routeOf", () => {
	it("names the proxy's own paths and leaves the site's alone", () => {
		const table: [string, string | null][] = [
			[loader, "loader"],
			[`${encodedPath}x`, "encoded"],
			["/_sgtm", "denied"],
			["/_sgtm/g/collect", "denied"],
			["/_gtg", "denied"],
			["/_gtg/gs/ccm/collect", "denied"],
			["/_op", null],
			["/_op/track", null],
			["/_op/op1.js", null],
			["/", null],
			["/blog", null],
			["/_sgtmx", null],
			["/x.js", null],
		];

		for (const [path, route] of table) {
			expect({ path, route: routeOf(new URL(`${origin}${path}`)) }).toEqual({ path, route });
		}
	});
});

describe("handle", () => {
	describe("loader", () => {
		it.effect("serves gtm.js from the gateway with the shim in front and hosts rewritten", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const request = new Request(`${origin}${loader}?x=1`, {
					headers: {
						"cf-connecting-ip": "203.0.113.9",
						"cf-ipcountry": "CZ",
						host: "site.example",
					},
				});

				const response = Option.getOrThrow(yield* run(request, fake));
				const body = yield* Effect.promise(() => response.text());

				const headers = new Headers(fake.calls[0]!.request.headers);
				expect(fake.calls.map((call) => [call.host, call.path])).toEqual([
					["gtm-ntq37t97.fps.goog", `/_gtg/gtm.js?id=${GTM_ID}`],
				]);
				expect(Object.fromEntries(headers)).toEqual({ "x-forwarded-country": "CZ" });
				expect(body.startsWith("(function (window) {")).toBe(true);
				expect(body).toContain(JSON.stringify(encodedPath));
				expect(body).toContain(`var PREFIXES = ["/_sgtm/","/_gtg/"]`);
				expect(body).toContain('var h="https://site.example/_gtg/gtag/js"');
				expect(body).toContain('"21":"site.example/_gtg"');
				expect(body.slice(body.indexOf("var h="))).not.toContain("googletagmanager.com");
				expect(response.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
				expect(response.headers.get("cache-control")).toBe("public, max-age=300");
			}),
		);

		it.effect("leaves every other Google host in the container alone", () =>
			Effect.gen(function* () {
				const hosts =
					'ok("www.google.com","/ccm/collect");f("https://stats.g.doubleclick.net/g/collect");' +
					'hn:"www.googleadservices.com"';
				const fake = upstream(() => script(hosts));
				const response = Option.getOrThrow(yield* run(new Request(`${origin}${loader}`), fake));

				expect(yield* Effect.promise(() => response.text())).toContain(hosts);
			}),
		);

		it.effect("is cached per path and country, except for server-side previews", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const cache = memoryCache();
				const target = `${origin}${loader}`;

				yield* run(new Request(`${target}?a=1`), fake, cache);
				const cached = yield* run(new Request(target), fake, cache);
				const preview = Option.getOrThrow(
					yield* run(
						new Request(target, { headers: { "x-gtm-server-preview": "abc" } }),
						fake,
						cache,
					),
				);

				expect(status(cached)).toBe(200);
				expect(preview.headers.get("cache-control")).toBe("no-store");
				expect(preview.headers.get("vary")).toBe("x-gtm-server-preview");
				expect([...cache.entries.keys()]).toEqual([`${target}?geo=-`]);
				expect(fake.calls).toHaveLength(2);
			}),
		);

		it.effect("is not cached when the gateway sets cookies", () =>
			Effect.gen(function* () {
				const cache = memoryCache();
				yield* run(
					new Request(`${origin}${loader}`),
					upstream(() => script(CONTAINER, { "set-cookie": "FPID=1" })),
					cache,
				);
				expect(cache.entries.size).toBe(0);
			}),
		);

		it.effect("retries twice, then answers 502", () =>
			Effect.gen(function* () {
				const fake = upstream(() => new Response("down", { status: 503 }));
				const fiber = yield* Effect.forkChild(run(new Request(`${origin}${loader}`), fake));
				yield* TestClock.adjust("1 second");
				expect(status(yield* Fiber.join(fiber))).toBe(502);
				expect(fake.calls).toHaveLength(3);
			}),
		);

		it.effect("does not send the browser to Google when the gateway redirects", () =>
			Effect.gen(function* () {
				const headers = { location: "https://www.googletagmanager.com/gtm.js" };
				const fake = upstream(() =>
					fake.calls.length === 1 ? new Response(null, { status: 302, headers }) : script(),
				);
				const fiber = yield* Effect.forkChild(run(new Request(`${origin}${loader}`), fake));
				yield* TestClock.adjust("1 second");
				expect(status(yield* Fiber.join(fiber))).toBe(200);
				expect(fake.calls).toHaveLength(2);
			}),
		);

		it.effect("recovers when a retry succeeds", () =>
			Effect.gen(function* () {
				const fake = upstream(() =>
					fake.calls.length === 1 ? new Response("down", { status: 503 }) : script(),
				);
				const fiber = yield* Effect.forkChild(run(new Request(`${origin}${loader}`), fake));
				yield* TestClock.adjust("1 second");
				expect(status(yield* Fiber.join(fiber))).toBe(200);
				expect(fake.calls).toHaveLength(2);
			}),
		);

		it.effect("times out a body that never finishes", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script(new ReadableStream() as unknown as string));
				const fiber = yield* Effect.forkChild(run(new Request(`${origin}${loader}`), fake));
				yield* TestClock.adjust("1 minute");
				expect(status(yield* Fiber.join(fiber))).toBe(502);
				expect(fake.calls).toHaveLength(3);
			}),
		);

		it.effect("passes a 4xx through uncached", () =>
			Effect.gen(function* () {
				const cache = memoryCache();
				const fake = upstream(() => new Response("no client", { status: 400 }));
				expect(status(yield* run(new Request(`${origin}${loader}`), fake, cache))).toBe(400);
				expect(fake.calls).toHaveLength(1);
				expect(cache.entries.size).toBe(0);
			}),
		);

		it.effect("answers an error page with its status alone", () =>
			Effect.gen(function* () {
				const fake = upstream(() => page(404));
				const response = Option.getOrThrow(yield* run(new Request(`${origin}${loader}`), fake));
				expect(response.status).toBe(404);
				expect(yield* Effect.promise(() => response.text())).toBe("");
			}),
		);

		it.effect("serves an empty, uncached script when gtmId is missing", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const response = Option.getOrThrow(
					yield* runWith(new Request(`${origin}${loader}`), { sgtm: fake }),
				);
				expect(response.status).toBe(200);
				expect(yield* Effect.promise(() => response.text())).toBe("");
				expect(response.headers.get("cache-control")).toBe("no-store");
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("serves an empty, uncached script when sGTM is missing", () =>
			Effect.gen(function* () {
				const response = Option.getOrThrow(
					yield* runWith(new Request(`${origin}${loader}`), { gtmId: GTM_ID }),
				);
				expect(response.status).toBe(200);
				expect(yield* Effect.promise(() => response.text())).toBe("");
				expect(response.headers.get("cache-control")).toBe("no-store");
			}),
		);
	});

	describe("encoded requests", () => {
		it.effect(
			"forwards an sGTM hit once, without the prefix, with method, body and filtered headers",
			() =>
				Effect.gen(function* () {
					const fake = upstream(() => new Response(null, { status: 204 }));
					const request = new Request(encoded("/_sgtm/g/collect?v=2&en=page_view"), {
						method: "POST",
						body: "en=scroll",
						headers: {
							cookie: "_ga=1; session=secret",
							"cf-connecting-ip": "203.0.113.9",
							"cf-ipcountry": "CZ",
							"x-forwarded-for": "198.51.100.1",
						},
					});

					expect(status(yield* run(request, fake))).toBe(204);

					const [call] = fake.calls;
					const headers = new Headers(call!.request.headers);
					expect(call!.path).toBe("/g/collect?v=2&en=page_view");
					expect(call!.request.method).toBe("POST");
					expect(headers.get("cookie")).toBe("_ga=1");
					expect(headers.get("x-forwarded-for")).toBe("203.0.113.9");
					expect(headers.get("cf-ipcountry")).toBe("CZ");
					expect(yield* Effect.promise(() => call!.request.text())).toBe("en=scroll");
				}),
		);

		it.effect("answers 404 when sGTM is not configured", () =>
			Effect.gen(function* () {
				const response = yield* runWith(new Request(encoded("/_sgtm/g/collect")), {
					gtmId: GTM_ID,
				});
				expect(status(response)).toBe(404);
			}),
		);

		it.effect("answers 404 to a plain request under the prefix, without calling sGTM", () =>
			Effect.gen(function* () {
				const fake = upstream(() => new Response(null, { status: 204 }));
				expect(status(yield* run(new Request(`${origin}/_sgtm/g/collect?v=2`), fake))).toBe(404);
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("refuses a token whose path would leave the upstream", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				expect(status(yield* run(new Request(encoded("/_sgtm//evil.example/x")), fake))).toBe(400);
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("refuses every sGTM path but the Google tag's own", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				for (const target of [
					"/_sgtm/data",
					"/_sgtm/data?v=2",
					"/_sgtm/g/collect/../../data",
					"/_sgtm/gtm/debug",
					"/_sgtm/gtag/js?id=G-X",
					"/_sgtm/",
				]) {
					expect({
						target,
						status: status(yield* run(new Request(encoded(target)), fake)),
					}).toEqual({
						target,
						status: 400,
					});
				}
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("refuses other Google hosts", () =>
			Effect.gen(function* () {
				const fake = upstream(() => page());
				for (const target of [
					"/_gext/googleads.g.doubleclick.net/sadbundle/1/index.html",
					"/_gext/googleads.g.doubleclick.net/pcs/click?adurl=https://evil.example/",
					"/_gext/www.google.com/ccm/collect",
				]) {
					expect(status(yield* run(new Request(encoded(target)), fake))).toBe(400);
				}
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("refuses to be opened as a page or in a frame", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				for (const headers of [
					{ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
					{ "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" },
					{ "sec-fetch-dest": "object" },
				] as Record<string, string>[]) {
					const request = new Request(encoded("/_gtg/gs/ccm/collect"));
					// A browser sets these itself; `new Request(url, { headers })` may refuse them.
					const spoofed = new Proxy(request, {
						get: (target, key) =>
							key === "headers" ? new Headers(headers) : Reflect.get(target, key, target),
					});
					expect(status(yield* run(spoofed, fake))).toBe(400);
				}
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("passes a redirect on without its body", () =>
			Effect.gen(function* () {
				const location = "https://www.google.cz/pagead/1p-user-list/1";
				const fake = upstream(
					() =>
						new Response("<a>moved</a>", {
							status: 302,
							headers: { "content-type": "text/html", location },
						}),
				);
				const response = Option.getOrThrow(
					yield* run(new Request(encoded("/_gtg/gs/ccm/collect")), fake),
				);
				expect([response.status, response.headers.get("location")]).toEqual([302, location]);
				expect(yield* Effect.promise(() => response.text())).toBe("");
			}),
		);

		it.effect("never answers with a page, only with its status", () =>
			Effect.gen(function* () {
				for (const [upstreamStatus, expected] of [
					[200, 502],
					[404, 404],
				] as const) {
					const fake = upstream(() => page(upstreamStatus));
					const response = Option.getOrThrow(
						yield* run(new Request(encoded("/_gtg/gs/ccm/collect")), fake),
					);
					expect(response.status).toBe(expected);
					expect(response.headers.get("content-type")).toBeNull();
					expect(yield* Effect.promise(() => response.text())).toBe("");
				}
			}),
		);

		it.effect("keeps the status of an empty answer typed as a page", () =>
			Effect.gen(function* () {
				// What Google's gateway answers to the container's usage pixel.
				for (const body of ["", null]) {
					const fake = upstream(
						() =>
							new Response(body, {
								headers: {
									"content-type": "text/html",
									...(body === null ? {} : { "content-length": "0" }),
								},
							}),
					);
					const response = Option.getOrThrow(
						yield* run(new Request(encoded("/_gtg/a?id=GTM-TEST")), fake),
					);
					expect(response.status).toBe(200);
					expect(response.headers.get("content-type")).toBeNull();
				}
			}),
		);

		it.effect("drops the encoding and the length of a body the runtime has decompressed", () =>
			Effect.gen(function* () {
				const fake = upstream(
					() =>
						new Response('{"ok":true}', {
							headers: {
								"content-type": "application/json",
								"content-encoding": "gzip",
								"content-length": "42",
							},
						}),
				);
				const response = Option.getOrThrow(
					yield* run(new Request(encoded("/_gtg/gs/ccm/collect")), fake),
				);
				expect(Object.fromEntries(response.headers)).toEqual({
					"content-type": "application/json",
				});
				expect(yield* Effect.promise(() => response.text())).toBe('{"ok":true}');
			}),
		);

		it.effect("rewrites hosts in scripts the container loads itself", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const response = Option.getOrThrow(
					yield* run(new Request(encoded("/_gtg/gtag/js?id=G-X")), fake),
				);
				const body = yield* Effect.promise(() => response.text());
				expect(fake.calls[0]!.path).toBe("/_gtg/gtag/js?id=G-X");
				expect(body).toBe(
					CONTAINER.replaceAll("https://www.googletagmanager.com", `${origin}/_gtg`).replaceAll(
						"www.googletagmanager.com",
						"site.example/_gtg",
					),
				);
			}),
		);

		it.effect("forwards a gateway request with its prefix to the container's gateway host", () =>
			Effect.gen(function* () {
				const sgtm = upstream(() => new Response(null, { status: 204 }));
				const gateway = upstream(() => new Response(null, { status: 200 }));
				const request = new Request(encoded("/_gtg/as/p/c/1?en=purchase&gcs=G111"), {
					headers: {
						"cf-connecting-ip": "203.0.113.9",
						"cf-ipcountry": "CZ",
						cookie: "_gcl_aw=1; session=secret",
					},
				});

				const response = yield* runWith(request, { gtmId: GTM_ID, sgtm, gateway });

				expect(status(response)).toBe(200);
				expect(sgtm.calls).toHaveLength(0);
				const [call] = gateway.calls;
				const headers = new Headers(call!.request.headers);
				expect([call!.host, call!.path]).toEqual([
					"gtm-ntq37t97.fps.goog",
					"/_gtg/as/p/c/1?en=purchase&gcs=G111",
				]);
				expect(headers.get("cookie")).toBe("_gcl_aw=1");
				expect(headers.get("x-forwarded-for")).toBe("203.0.113.9");
				expect(headers.get("x-forwarded-country")).toBe("CZ");
			}),
		);

		it.effect("answers 404 to a gateway request without a container id", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const response = yield* runWith(new Request(encoded("/_gtg/gs/ccm/collect")), {
					sgtm: fake,
				});
				expect(status(response)).toBe(404);
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("refuses a gateway token whose path would leave the gateway", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				expect(status(yield* run(new Request(encoded("/_gtg//evil.example/x")), fake))).toBe(400);
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("answers 400 when the token names an unknown prefix", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				expect(status(yield* run(new Request(encoded("/_nope/x")), fake))).toBe(400);
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("answers 400 to a token the shim did not issue", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const response = yield* run(new Request(`${origin}${encodedPath}garbage`), fake);
				expect(status(response)).toBe(400);
				expect(fake.calls).toHaveLength(0);
			}),
		);

		it.effect("answers 502 without retrying when sGTM hangs", () =>
			Effect.gen(function* () {
				const fake = upstream(() => "hang");
				const fiber = yield* Effect.forkChild(
					run(new Request(encoded("/_sgtm/g/collect?v=2")), fake),
				);
				yield* TestClock.adjust("5 seconds");
				expect(status(yield* Fiber.join(fiber))).toBe(502);
				expect(fake.calls).toHaveLength(1);
			}),
		);
	});

	describe("cookie cleanup", () => {
		it.effect("expires what the hit's gcs denies", () =>
			Effect.gen(function* () {
				const fake = upstream(() => new Response(null, { status: 204 }));
				const request = new Request(encoded("/_sgtm/g/collect?v=2&gcs=G100"), {
					headers: { cookie: "_ga=1; FPID=2; _fbp=3" },
				});

				expect(setCookies(yield* run(request, fake))).toEqual([
					expiring("_ga"),
					expiring("_ga", "site.example"),
					expiring("FPID"),
					expiring("FPID", "site.example"),
					expiring("_fbp"),
					expiring("_fbp", "site.example"),
				]);
			}),
		);

		it.effect("expires only the storage the hit denies", () =>
			Effect.gen(function* () {
				const fake = upstream(() => new Response(null, { status: 204 }));
				const request = new Request(encoded("/_sgtm/g/collect?v=2&gcs=G101"), {
					headers: { cookie: "_ga=1; _fbp=2" },
				});

				expect(setCookies(yield* run(request, fake))).toEqual([
					expiring("_fbp"),
					expiring("_fbp", "site.example"),
				]);
			}),
		);

		it.effect("expires nothing with full consent and keeps sGTM's own Set-Cookie", () =>
			Effect.gen(function* () {
				const fake = upstream(
					() => new Response(null, { status: 204, headers: { "set-cookie": "FPGSID=kept" } }),
				);
				const request = new Request(encoded("/_sgtm/g/collect?v=2&gcs=G111"), {
					headers: { cookie: "_ga=1; _fbp=2" },
				});

				expect(setCookies(yield* run(request, fake))).toEqual(["FPGSID=kept"]);
			}),
		);

		it.effect("keeps sGTM's cookies off a domain the site shares", () =>
			Effect.gen(function* () {
				const headers = { "set-cookie": "FPLC=1; Domain=site.example; Path=/" };
				const fake = upstream(() => new Response(null, { status: 204, headers }));
				const host = "a.site.example";
				const target = encodeToken("/_sgtm/g/collect?v=2&gcs=G111", new Uint8Array(4));
				const request = new Request(`https://${host}${encodedPrefix(host)}${target}`);

				expect(
					setCookies(yield* runWith(request, { sgtm: fake, cookieScope: { domain: host } })),
				).toEqual(["FPLC=1; Domain=a.site.example; Path=/"]);
			}),
		);

		it.effect("expires nothing when the hit carries no gcs", () =>
			Effect.gen(function* () {
				const fake = upstream(() => new Response(null, { status: 204 }));
				const request = new Request(encoded("/_sgtm/g/collect?v=2"), {
					headers: { cookie: "_ga=1; FPID=2" },
				});

				expect(setCookies(yield* run(request, fake))).toEqual([]);
			}),
		);

		it.effect("leaves the loader answer alone", () =>
			Effect.gen(function* () {
				const fake = upstream(() => script());
				const request = new Request(`${origin}${loader}`, { headers: { cookie: "FPID=1" } });

				expect(setCookies(yield* run(request, fake))).toEqual([]);
			}),
		);
	});

	describe("google override", () => {
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it("accepts origin-only URLs, path prefixes, trailing slashes and bindings; rejects query/hash/non-http", () => {
			const okPrefix = resolveOptions({
				gtmId: GTM_ID,
				sgtm: "http://localhost:4002",
				google: "http://localhost:4002/google",
			});
			expect(okPrefix.warnings).toEqual([]);
			expect(okPrefix.googleInvalid).toBe(false);
			expect(okPrefix.google).toBeInstanceOf(URL);

			const okOrigin = resolveOptions({
				gtmId: GTM_ID,
				sgtm: "http://localhost:4002",
				google: "http://localhost:4002/",
			});
			expect(okOrigin.warnings).toEqual([]);
			expect(okOrigin.googleInvalid).toBe(false);

			const okBinding = resolveOptions({
				gtmId: GTM_ID,
				sgtm: "http://localhost:4002",
				google: { fetch: async () => new Response(null, { status: 204 }) },
			});
			expect(okBinding.warnings).toEqual([]);
			expect(okBinding.googleInvalid).toBe(false);

			for (const bad of [
				"not-a-url",
				"ftp://localhost:4002/google",
				"http://localhost:4002/google?x=1",
				"http://localhost:4002/google#frag",
			]) {
				const res = resolveOptions({
					gtmId: GTM_ID,
					sgtm: "http://localhost:4002",
					google: bad,
				});
				expect(res.google).toBeUndefined();
				expect(res.googleInvalid).toBe(true);
				expect(res.warnings).toHaveLength(1);
				expect(res.warnings[0]).toContain("google");
			}
		});

		it.effect("strips a trailing slash on the google base URL", () =>
			Effect.gen(function* () {
				const seen: string[] = [];
				vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
					seen.push(input instanceof Request ? input.url : String(input));
					return new Response(null, { status: 204 });
				});
				const resolved = resolveOptions({
					gtmId: GTM_ID,
					sgtm: "http://localhost:4002",
					google: "http://localhost:4002/google/",
				});
				const res = yield* handle(new Request(encoded("/_gtg/gs/ccm/collect"))).pipe(
					Effect.provide(
						Layer.mergeAll(
							ProxyConfig.layer(resolved),
							Sgtm.layer(resolved.sgtm),
							Gateway.layer(resolved.google, resolved.googleInvalid),
							memoryCache().layer,
							FailureLog.layer,
						),
					),
				);
				expect(status(res)).toBe(204);
				expect(seen).toEqual([
					"http://localhost:4002/google/gtm-ntq37t97.fps.goog/_gtg/gs/ccm/collect",
				]);
			}),
		);
	});
});
