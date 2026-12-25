import type { ImageMetadata, ImageTransform } from "astro";
import { describe, expect, it } from "vitest";

import { GET } from "../src/images/endpoint.js";
import { images } from "../src/images/index.js";
import service from "../src/images/service.js";
import { WIDTHS } from "../src/images/widths.js";

const PHOTO = "https://site.test/_emdash/api/media/file/01ABC.jpg";
const imageConfig = {
	endpoint: { route: "/_image" },
	domains: ["site.test"],
	remotePatterns: [],
} as unknown as Parameters<typeof service.getURL>[1];
const logger = {} as never;

/** What `getImage()` prints for an image: the `src` and the candidates of its `srcset`. */
async function print(options: ImageTransform) {
	const url = (transform: ImageTransform) => service.getURL(transform, imageConfig, logger);
	const candidates = (await service.getSrcSet?.(options, imageConfig, logger)) ?? [];
	return {
		src: await url(options),
		srcset: await Promise.all(
			candidates.map(async ({ transform, descriptor }) => ({
				url: await url(transform),
				descriptor,
				transform,
			})),
		),
	};
}
const photo = (options: Partial<ImageTransform>) =>
	print({
		src: PHOTO,
		width: 800,
		height: 533,
		format: "webp",
		fit: "cover",
		position: "center",
		...options,
	});
const widthOf = (url: string) => new URL(url, "https://site.test").searchParams.get("w");

const get = async (query: string) =>
	(await GET({ request: new Request(`https://site.test/_image?${query}`) } as never)) as Response;

describe("service", () => {
	it("prints each file once, described by its width", async () => {
		const { src, srcset } = await photo({ widths: [640, 750, 800, 828, 1080, 1280, 1600] });
		expect(srcset.map(({ url, descriptor }) => [widthOf(url), descriptor])).toEqual([
			["800", "800w"],
			["1200", "1200w"],
			["1600", "1600w"],
		]);
		expect(src).toBe(srcset[0]?.url);
	});

	it("prints one file for an image that pages show in different sizes and crops", async () => {
		const urls = await Promise.all([
			photo({}),
			photo({ width: 640, height: 427 }),
			photo({ width: 600, height: 600, position: "top" }),
		]);
		expect(new Set(urls.map(({ src }) => src)).size).toBe(1);
	});

	it("never prints more than the largest width", async () => {
		const { srcset } = await photo({ width: 4000, height: 3000, widths: [4000, 8000] });
		expect(srcset.map(({ descriptor }) => descriptor)).toEqual(["2560w"]);
	});

	it("keeps density descriptors, without a second one for the same file", async () => {
		const twoFiles = await photo({ width: 400, height: 400, densities: [1, 2] });
		const oneFile = await photo({ width: 150, height: 150, densities: [1, 2] });
		const sizes = [twoFiles, oneFile].map(({ srcset }) =>
			srcset.map(({ url, descriptor }) => `${widthOf(url)} ${descriptor}`),
		);
		expect(sizes).toEqual([["480 1x", "800 2x"], ["480 1x"]]);
	});

	it("describes an imported image by its own width where that is smaller", async () => {
		const src: ImageMetadata = { src: "/_astro/a.png", width: 1000, height: 500, format: "png" };
		const { srcset } = await print({ src, width: 700, height: 350, widths: [700, 1400] });
		expect(
			srcset.map(({ url, descriptor, transform }) => [
				widthOf(url),
				descriptor,
				transform.width,
				transform.height,
			]),
		).toEqual([
			["800", "800w", 800, 400],
			["1200", "1000w", 1000, 500],
		]);
	});

	it("leaves an image Astro may not process alone", async () => {
		const src = "https://elsewhere.test/a.jpg";
		expect((await photo({ src })).src).toBe(src);
	});

	it("leaves the attributes of the <img> as they were", async () => {
		expect(
			await service.getHTMLAttributes?.(
				{ src: PHOTO, width: 533, height: 800 },
				imageConfig,
				logger,
			),
		).toMatchObject({ width: 533, height: 800 });
	});
});

describe("endpoint", () => {
	it("hands every URL the service prints to EmDash", async () => {
		const { src, srcset } = await photo({ quality: 90, widths: [300, 800, 1600, 5000] });
		const urls = [src, ...srcset.map(({ url }) => url)];
		const answers = await Promise.all(urls.map((url) => get(url.split("?")[1] ?? "")));
		expect(answers.map(({ status }) => status)).toEqual(urls.map(() => 200));
	});

	it("reaches EmDash with one query per width, whatever is asked", async () => {
		const href = encodeURIComponent(PHOTO);
		const asked = [
			...Array.from({ length: 300 }, (_, i) => `w=${i * 17}&h=${i * 13}`),
			"",
			"w=",
			"w=abc",
			"w=-5",
			"w=1e9",
			"w=800.5",
			"w=0x320",
			"w=800&w=801",
			"w=800&h=1",
			"w=800&fit=cover&position=top",
			"w=800&background=red",
			"w=800&blur=3",
			"w=800&x=1",
		];
		const transformed = await Promise.all(
			asked.map(async (query) => {
				const first = await get(`href=${href}&${query}`);
				if (first.status === 200) return first.text();
				expect(first.status).toBe(301);
				const location = first.headers.get("location") ?? "";
				expect(location.startsWith("/_image?")).toBe(true);
				const second = await get(location.split("?")[1] ?? "");
				expect(second.status).toBe(200);
				return second.text();
			}),
		);
		expect(new Set(transformed)).toEqual(new Set(WIDTHS.map((w) => `?href=${href}&w=${w}`)));
	});

	it("redirects an address the site printed before to the width that covers it", async () => {
		const response = await get(
			`href=${encodeURIComponent(PHOTO)}&w=1066&h=1600&f=webp&fit=cover&position=center`,
		);
		expect(response.status).toBe(301);
		expect(response.headers.get("location")).toBe(
			`/_image?href=${encodeURIComponent(PHOTO)}&w=1200&f=webp`,
		);
	});

	it("does not redirect a query that only encodes its values differently", async () => {
		expect((await get(`href=${PHOTO}&w=800&f=webp`)).status).toBe(200);
	});
});

/** What `images()` changes in a site with this image configuration. */
function setup(image: unknown) {
	let update: { image?: unknown } = {};
	const middleware: unknown[] = [];
	images().hooks["astro:config:setup"]?.({
		config: { image },
		addMiddleware: (entry: unknown) => middleware.push(entry),
		updateConfig: (value: typeof update) => (update = value),
	} as never);
	return { ...update, middleware };
}

describe("integration", () => {
	const split = { build: { entrypoint: "build" }, runtime: { entrypoint: "runtime" } };

	it("replaces the runtime service and EmDash's endpoint, and adds the conversion", () => {
		const update = setup({
			endpoint: { route: "/_image", entrypoint: "@emdash-cms/cloudflare/image-endpoint" },
			service: split,
		});
		expect(update.image).toEqual({
			service: { runtime: { entrypoint: "@numoteq/emdash-kit/images/service" } },
			endpoint: { entrypoint: "@numoteq/emdash-kit/images/endpoint" },
		});
		expect(update.middleware).toEqual([
			{ entrypoint: "@numoteq/emdash-kit/images/middleware", order: "pre" },
		]);
	});

	it("refuses to run where EmDash's endpoint is not installed yet", () => {
		expect(() =>
			setup({
				endpoint: {
					route: "/_image",
					entrypoint: "@astrojs/cloudflare/image-transform-endpoint",
				},
				service: split,
			}),
		).toThrow("after emdash()");
	});
});
