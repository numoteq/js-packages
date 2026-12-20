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

	it("routes gateway and /_gext requests through the google base URL override", async () => {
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

		const gextResponse = await handler(
			new Request(encoded("/_gext/pagead2.googlesyndication.com/ccm/collect?en=page_view")),
		);
		expect(gextResponse!.status).toBe(200);

		const blocked = await handler(new Request(encoded("/_gext/evil.example/ccm/collect")));
		expect(blocked!.status).toBe(400);

		expect(gatewayCalls).toEqual([
			`http://localhost:4002/google/gtm-ntq37t97.fps.goog/_gtg/gtm.js?id=${GTM_ID}`,
			"http://localhost:4002/google/gtm-ntq37t97.fps.goog/_gtg/gs/ccm/collect?en=page_view&tid=AW-1",
			"http://localhost:4002/google/pagead2.googlesyndication.com/ccm/collect?en=page_view",
		]);
	});

	it("routes gateway and /_gext requests through a google binding override", async () => {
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
		expect(
			(await handler(new Request(encoded("/_gext/www.google.com/ccm/collect?en=view"))))!.status,
		).toBe(200);
		expect(calls).toEqual([
			`http://analytics.internal/gtm-ntq37t97.fps.goog/_gtg/gtm.js?id=${GTM_ID}`,
			"http://analytics.internal/www.google.com/ccm/collect?en=view",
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
		expect((await handler(new Request(encoded("/_gext/www.google.com/ccm/collect"))))!.status).toBe(
			502,
		);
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
