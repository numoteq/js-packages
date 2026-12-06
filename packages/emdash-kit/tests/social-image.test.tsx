import type { MediaValue } from "emdash";
import { render } from "takumi-js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { type CardBuilder, socialImage } from "../src/social-image.js";

let siteVersion = "1";
const image = socialImage({ css: "", source: "card", version: async () => siteVersion });

const files = new Map<string, Uint8Array>();
let reads: string[] = [];
let storageAnswers = true;
const locals = {
	emdash: {
		storage: {
			download: async (key: string) => {
				reads.push(key);
				const file = files.get(key);
				if (!storageAnswers || !file) throw new Error(`no ${key}`);
				return { body: new Response(new Uint8Array(file)).body! };
			},
		},
	},
};

const logo: MediaValue = { id: "logo-1", mimeType: "image/png", meta: { storageKey: "logo.png" } };
let builds = 0;
let sizes: number[] = [];
const card: CardBuilder = async ({ params, fit, media }) => {
	builds++;
	if (params.title === "none") return null;
	const size = await fit({
		text: params.title ?? "",
		draw: (text, px) => <div style={{ fontSize: px, lineHeight: 1.1 }}>{text}</div>,
		box: { width: 1000, height: 300 },
		lineHeight: 1.1,
		maxLines: 3,
	});
	sizes.push(size);
	const src = await media(logo);
	return (
		<div style={{ display: "flex", width: "100%", height: "100%" }}>
			{src && <img src={src} style={{ height: 56 }} />}
			<div style={{ fontSize: size }}>{params.title}</div>
		</div>
	);
};
const GET = image.route(card);

const get = (path: string) =>
	GET({ request: new Request(`https://site.test${path}`), locals } as never) as Promise<Response>;

const signed = async (params: Record<string, string>) => {
	const path = await image.url(params);
	if (!path) throw new Error("expected a URL");
	return path;
};

beforeAll(async () => {
	files.set(
		"logo.png",
		new Uint8Array(
			await render(<div style={{ width: 8, height: 8, background: "red" }} />, {
				width: 8,
				height: 8,
			}),
		),
	);
});

beforeEach(() => {
	siteVersion = "1";
	reads = [];
	builds = 0;
	sizes = [];
	storageAnswers = true;
});

describe("url", () => {
	it("signs the params whatever their order, trimmed and without the empty ones", async () => {
		const path = await signed({ title: "Kontakt", badge: "Článek" });
		expect(
			await image.url({ badge: " Článek ", category: "", tag: undefined, title: "Kontakt" }),
		).toBe(path);
		const query = new URL(path, "https://site.test").searchParams;
		expect([...query.keys()]).toEqual(["badge", "title", "v", "s"]);
	});

	it("has no URL without a param", async () => {
		expect(await image.url({ title: " " })).toBeNull();
	});

	it("refuses the keys of the URL itself", async () => {
		await expect(image.url({ title: "A", v: "x" })).rejects.toThrow("cannot use v");
	});

	it("neither builds the card nor reads media", async () => {
		await signed({ title: "Kontakt" });
		expect(builds).toBe(0);
		expect(reads).toEqual([]);
	});
});

describe("route", () => {
	it("draws the site's card for a signed URL", async () => {
		const response = await get(await signed({ title: "Kontakt" }));
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/png");
		expect(response.headers.get("cache-control")).toContain("immutable");
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect([...bytes.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
		expect(builds).toBe(1);
		expect(reads).toEqual(["logo.png"]);
	});

	it("answers 404 for params it did not sign, before building the card", async () => {
		const path = await signed({ title: "Kontakt" });
		const url = new URL(path, "https://site.test");
		const changed = new URL(url);
		changed.searchParams.set("title", "Jiný text");
		const added = new URL(url);
		added.searchParams.set("badge", "Článek");
		const repeated = `${path}&title=Kontakt`;
		const unsigned = new URL(url);
		unsigned.searchParams.delete("s");
		const targets = [changed, added, unsigned].map((u) => `${u.pathname}${u.search}`);
		const responses = await Promise.all([...targets, repeated].map(get));
		expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404]);
		expect(builds).toBe(0);
		expect(reads).toEqual([]);
	});

	it("leads a URL of an earlier version to the current image", async () => {
		const old = await signed({ title: "Kontakt" });
		siteVersion = "2";
		const response = await get(old);
		expect(response.status).toBe(302);
		expect(response.headers.get("location")).toBe(await signed({ title: "Kontakt" }));
		expect(builds).toBe(0);
	});

	it("answers 404 when the site has no card for the params", async () => {
		expect((await get(await signed({ title: "none" }))).status).toBe(404);
	});

	it("draws the card without media Takumi cannot decode", async () => {
		const good = files.get("logo.png")!;
		files.set("logo.png", new Uint8Array([1, 2, 3]));
		try {
			expect((await get(await signed({ title: "Kontakt" }))).status).toBe(200);
			expect(builds).toBe(2);
		} finally {
			files.set("logo.png", good);
		}
	});

	it("answers 500 when the storage does not answer, so nothing is cached", async () => {
		storageAnswers = false;
		expect((await get(await signed({ title: "Kontakt" }))).status).toBe(500);
	});

	it("fits a short title larger than a long one, within the sizes", async () => {
		await get(await signed({ title: "Kontakt" }));
		await get(
			await signed({
				title: "Jak hlídáme, chráníme a zálohujeme tvoji aplikaci, aby běžela i v noci a o víkendu",
			}),
		);
		const [short = 0, long = 0] = sizes;
		expect(short).toBe(96);
		expect(long).toBeGreaterThanOrEqual(48);
		expect(long).toBeLessThan(short);
	});
});
