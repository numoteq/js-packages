import { describe, expect, it } from "@effect/vitest";

import { decodeToken } from "../src/codec.js";
import { encodedPrefix, loaderPath } from "../src/paths.js";
import { renderShim, shimSource } from "../src/shim.js";

const origin = "https://site.example";
const encoded = encodedPrefix("site.example");

/** Stand-in for TrustedScriptURL: an opaque object that stringifies to the URL. */
class FakeTrustedScriptURL {
	constructor(private readonly url: string) {}
	toString(): string {
		return this.url;
	}
}

/** Runs the shim against a minimal fake window and records what reaches the native APIs. */
function install(options: { times?: number; trustedTypes?: boolean } = {}) {
	const sent: unknown[] = [];

	const element = (enforce = false) =>
		class {
			#src: unknown = "";
			get src(): unknown {
				return this.#src;
			}
			set src(value: unknown) {
				if (enforce && typeof value === "string") throw new TypeError("TrustedScriptURL required");
				this.#src = value;
				sent.push(value);
			}
		};

	// An iframe whose empty document is its own realm, as the one gtag nests the worker iframe in.
	const child = { HTMLIFrameElement: element() };
	const frame = element();
	Object.defineProperty(frame.prototype, "contentDocument", {
		configurable: true,
		get: () => ({ defaultView: child }),
	});

	const window: Record<string, unknown> = {
		location: { href: `${origin}/blog/`, origin },
		crypto: globalThis.crypto,
		URL: globalThis.URL,
		btoa: globalThis.btoa,
		fetch: (input: unknown) => {
			sent.push(input);
			return Promise.resolve(new Response("ok"));
		},
		navigator: {
			sendBeacon: (url: unknown) => {
				sent.push(url);
				return true;
			},
		},
		HTMLScriptElement: element(options.trustedTypes),
		HTMLImageElement: element(),
		HTMLIFrameElement: frame,
	};

	const run = new Function("window", shimSource(encoded)) as (window: unknown) => void;
	for (let index = 0; index < (options.times ?? 1); index += 1) run(window);

	const create = (name: string) => new (window[name] as new () => { src: unknown })();
	return { window, sent, create };
}

/** The internal path an encoded URL stands for, or `null` when it was not encoded. */
function decoded(value: unknown): string | null {
	const url = new URL(String(value));
	if (url.origin !== origin || !url.pathname.startsWith(encoded)) return null;
	return decodeToken(url.pathname.slice(encoded.length));
}

const sgtmHit = "/_sgtm/g/collect?v=2&tid=G-WSNXXNBYV7&en=page_view";
const secondHit = "/_sgtm/g/collect?v=2&tid=G-WSNXXNBYV7&en=scroll";

describe("shim", () => {
	it("encodes fetch, sendBeacon, script and image requests", async () => {
		const { window, sent, create } = install();

		await (window["fetch"] as (input: unknown) => Promise<Response>)(`${origin}${sgtmHit}`);
		await (window["fetch"] as (input: unknown) => Promise<Response>)(new URL(sgtmHit, origin));
		(window["navigator"] as { sendBeacon: (url: string) => boolean }).sendBeacon(secondHit);
		create("HTMLScriptElement").src = "/_gtg/gtag/js?id=G-WSNXXNBYV7";
		create("HTMLImageElement").src = `${origin}${secondHit}`;

		expect(sent.map(decoded)).toEqual([
			sgtmHit,
			sgtmHit,
			secondHit,
			"/_gtg/gtag/js?id=G-WSNXXNBYV7",
			secondHit,
		]);
		for (const value of sent) {
			expect(String(value)).not.toMatch(/_sgtm|_gtg/);
			expect(String(value)).not.toContain("collect");
		}
	});

	it("encodes requests under the gateway prefix the same way", async () => {
		const { window, sent, create } = install();
		const adsHit = "/_gtg/gs/ccm/collect?en=page_view&tid=AW-18110758863";

		await (window["fetch"] as (input: unknown) => Promise<Response>)(`${origin}${adsHit}`);
		create("HTMLImageElement").src = adsHit;

		expect(sent.map(decoded)).toEqual([adsHit, adsHit]);
		for (const value of sent) {
			expect(String(value)).not.toContain("/_gtg");
			expect(String(value)).not.toContain("ccm");
		}
	});

	it("gives every request a different token", () => {
		const { sent, create } = install();
		create("HTMLImageElement").src = sgtmHit;
		create("HTMLImageElement").src = sgtmHit;
		expect(sent[0]).not.toBe(sent[1]);
	});

	it("gives a script the same token on every page, so the browser can cache it", () => {
		const script = "/_gtg/gtag/js?id=G-WSNXXNBYV7";
		const pages = [install(), install()];
		for (const { create } of pages) {
			create("HTMLScriptElement").src = script;
			create("HTMLScriptElement").src = `${script}&l=x`;
		}
		const [first, second] = pages.map(({ sent }) => sent);

		expect(first).toEqual(second);
		expect(first![0]).not.toBe(first![1]);
		expect(first!.map(decoded)).toEqual([script, `${script}&l=x`]);
	});

	it("loads Tag Assistant's scripts from Google, where they live", () => {
		const { sent, create } = install();
		create("HTMLScriptElement").src = `${origin}/_gtg/debug/bootstrap?id=GTM-1&src=GTM&cond=2`;
		expect(sent).toEqual([
			"https://www.googletagmanager.com/debug/bootstrap?id=GTM-1&src=GTM&cond=2",
		]);
	});

	it("leaves other origins, other paths, the loader and encoded URLs alone", () => {
		const { sent, create } = install();
		const untouched = [
			"https://www.google-analytics.com/g/collect?v=2",
			"https://www.google.com/ccm/collect?tid=AW-1",
			"https://other.example/_sgtm/g/collect",
			"/api/contact",
			"/_sgtm",
			loaderPath("site.example"),
			`${encoded}abc`,
		];
		for (const url of untouched) create("HTMLImageElement").src = url;
		expect(sent).toEqual(untouched);
	});

	it("never loads the service worker iframe, but leaves other iframes alone", () => {
		const { sent, create } = install();
		create("HTMLIFrameElement").src =
			"/_sgtm/_/service_worker/6a60/sw_iframe.html?origin=https%3A%2F%2Fsite.example";
		create("HTMLIFrameElement").src = "https://www.youtube.com/embed/x";
		expect(sent).toEqual(["https://www.youtube.com/embed/x"]);
	});

	it("never loads the service worker iframe from inside a same-origin frame either", () => {
		const { sent, create } = install();
		const outer = create("HTMLIFrameElement") as unknown as {
			contentDocument: { defaultView: Record<string, new () => { src: unknown }> };
		};
		const Inner = outer.contentDocument.defaultView["HTMLIFrameElement"]!;
		new Inner().src = "/_sgtm/_/service_worker/6a60/sw_iframe.html";
		new Inner().src = "/embed";
		expect(sent).toEqual(["/embed"]);
	});

	it("encodes TrustedScriptURL values and falls back where Trusted Types reject strings", () => {
		const plain = install();
		plain.create("HTMLScriptElement").src = new FakeTrustedScriptURL(
			`${origin}/_gtg/gtag/js?id=G-X`,
		);
		expect(decoded(plain.sent[0])).toBe("/_gtg/gtag/js?id=G-X");

		const enforced = install({ trustedTypes: true });
		const original = new FakeTrustedScriptURL(`${origin}/_gtg/gtag/js?id=G-X`);
		enforced.create("HTMLScriptElement").src = original;
		expect(enforced.sent).toEqual([original]);
	});

	it("hooks only once when loaded twice", () => {
		const { sent, create } = install({ times: 2 });
		create("HTMLImageElement").src = sgtmHit;
		expect(decoded(sent[0])).toBe(sgtmHit);
	});

	it("renders as a self-contained IIFE", () => {
		expect(renderShim(encoded)).toMatch(/^\(function \(window\) \{\n[\s\S]*\n\}\)\(window\);\n$/);
	});
});
