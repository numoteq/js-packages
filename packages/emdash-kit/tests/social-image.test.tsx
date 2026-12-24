import { env } from "cloudflare:workers";
import type { MediaValue } from "emdash";
import { render } from "takumi-js";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { type CardContext, socialImage } from "../src/social-image.js";

interface CardParams {
	title: string;
	badge?: string;
}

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
let seen: CardParams[] = [];
async function card({ params, fit, media }: CardContext<CardParams>) {
	builds++;
	seen.push(params);
	if (params.title === "none") return null;
	const size = await fit({
		text: params.title,
		draw: (text, px) => <div style={{ fontSize: px, lineHeight: 1.1 }}>{text}</div>,
		box: { width: 1000, height: 300 },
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
}

const image = socialImage<CardParams>({ css: "" });
const GET = image.route(card);

const get = (path: string, handler = GET) =>
	handler({
		request: new Request(`https://site.test${path}`),
		locals,
	} as never) as Promise<Response>;

const signed = async (params: Parameters<typeof image.url>[0], from = image) => {
	const path = await from.url(params);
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
	reads = [];
	builds = 0;
	sizes = [];
	seen = [];
	storageAnswers = true;
});

describe("url", () => {
	it("signs the params whatever their order and leaves out those without a value", async () => {
		const path = await signed({ title: "Kontakt", badge: "Článek" });
		expect(await image.url({ badge: "Článek", title: "Kontakt" })).toBe(path);
		expect(await image.url({ title: "Kontakt", badge: null })).toBe(
			await image.url({ title: "Kontakt" }),
		);
		const query = new URL(path, "https://site.test").searchParams;
		expect([...query.keys()]).toEqual(["badge", "title", "v", "s"]);
		expect(query.get("v")).toBe("version-1");
	});

	it("takes the card's params only", async () => {
		// The calls run; what this checks is that the type checker refuses them.
		await expect(
			// @ts-expect-error a key the card does not have
			image.url({ title: "A", category: "B" }),
		).resolves.toBeTypeOf("string");
		await expect(
			// @ts-expect-error the card's title is required
			image.url({ badge: "B" }),
		).resolves.toBeTypeOf("string");
		await expect(
			// @ts-expect-error a required param cannot be null
			image.url({ title: null }),
		).resolves.toBeTypeOf("string");
		expect(
			// @ts-expect-error a card for other params
			image.route(async ({ params }: CardContext<{ heading: string }>) => (
				<div>{params.heading}</div>
			)),
		).toBeTypeOf("function");
	});

	it("refuses the keys of the URL itself", async () => {
		await expect(image.url({ title: "A", v: "x" } as CardParams)).rejects.toThrow("cannot use v");
	});

	it("neither builds the card nor reads media", async () => {
		await signed({ title: "Kontakt" });
		expect(builds).toBe(0);
		expect(reads).toEqual([]);
	});

	it("has none without the version metadata binding", async () => {
		const metadata = env.CF_VERSION_METADATA;
		delete env.CF_VERSION_METADATA;
		try {
			expect(await socialImage<CardParams>({ css: "" }).url({ title: "A" })).toBeNull();
		} finally {
			env.CF_VERSION_METADATA = metadata;
		}
	});
});

describe("route", () => {
	it("draws the site's card for a signed URL, cached for a day", async () => {
		const response = await get(await signed({ title: "Kontakt", badge: "Článek" }));
		expect(response.status).toBe(200);
		expect(response.headers.get("content-type")).toBe("image/png");
		expect(response.headers.get("cache-control")).toBe("public, max-age=86400");
		const bytes = new Uint8Array(await response.arrayBuffer());
		expect([...bytes.subarray(1, 4)]).toEqual([0x50, 0x4e, 0x47]);
		expect(seen).toEqual([{ title: "Kontakt", badge: "Článek" }]);
		expect(reads).toEqual(["logo.png"]);
	});

	it("answers 404 for params it did not sign, before building the card", async () => {
		const path = await signed({ title: "Kontakt" });
		const url = new URL(path, "https://site.test");
		const changed = new URL(url);
		changed.searchParams.set("title", "Jiný text");
		const added = new URL(url);
		added.searchParams.set("badge", "Článek");
		const emptyAdded = new URL(url);
		emptyAdded.searchParams.set("badge", "");
		const unsigned = new URL(url);
		unsigned.searchParams.delete("s");
		const otherVersion = new URL(url);
		otherVersion.searchParams.set("v", "version-0");
		const targets = [changed, added, emptyAdded, unsigned, otherVersion].map(
			(u) => `${u.pathname}${u.search}`,
		);
		const responses = await Promise.all([...targets, `${path}&title=Kontakt`].map((t) => get(t)));
		expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404, 404, 404]);
		expect(builds).toBe(0);
		expect(reads).toEqual([]);
	});

	it("draws a URL of another version, cached for a minute in the browser and at the edge", async () => {
		const old = await signed({ title: "Kontakt" });
		const put = vi.spyOn(caches.default, "put");
		const metadata = env.CF_VERSION_METADATA;
		env.CF_VERSION_METADATA = { id: "version-2" };
		try {
			const next = socialImage<CardParams>({ css: "" });
			const current = await signed({ title: "Kontakt" }, next);
			expect(new URL(current, "https://site.test").searchParams.get("v")).toBe("version-2");
			const answers = [
				// An old URL asked for after a deploy.
				await get(old, next.route(card)),
				// A new URL that the earlier version still answers during a deploy.
				await get(current),
				await get(current, next.route(card)),
			];
			expect(answers.map((response) => response.status)).toEqual([200, 200, 200]);
			const expected = ["public, max-age=60", "public, max-age=60", "public, max-age=86400"];
			expect(answers.map((response) => response.headers.get("cache-control"))).toEqual(expected);
			expect(put.mock.calls.map(([, stored]) => stored.headers.get("cache-control"))).toEqual(
				expected,
			);
		} finally {
			put.mockRestore();
			env.CF_VERSION_METADATA = metadata;
		}
	});

	it("answers 404 when the site has no card for the params", async () => {
		expect((await get(await signed({ title: "none" }))).status).toBe(404);
	});

	it("draws the card without media Takumi cannot decode", async () => {
		const good = files.get("logo.png")!;
		files.set("logo.png", new Uint8Array([1, 2, 3]));
		try {
			expect((await get(await signed({ title: "Kontakt" }))).status).toBe(200);
			expect(builds).toBe(1);
		} finally {
			files.set("logo.png", good);
		}
	});

	it("answers 500 when the storage does not answer, so nothing is cached", async () => {
		storageAnswers = false;
		expect((await get(await signed({ title: "Kontakt" }))).status).toBe(500);
	});

	it("fits a short title larger than a long one, within the sizes and lines", async () => {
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
