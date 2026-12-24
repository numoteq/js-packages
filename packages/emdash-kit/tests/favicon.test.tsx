import { render } from "takumi-js";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { favicon } from "../src/favicon.js";

const settings = {
	favicon: { mediaId: "media-1", url: "/_emdash/api/media/file/icon.png", width: 512, height: 512 },
};
vi.mock("emdash", async (original) => ({
	...(await original<typeof import("emdash")>()),
	getSiteSettings: async () => settings,
}));

const files = new Map<string, Uint8Array>();
const locals = {
	emdash: {
		storage: {
			download: async (key: string) => {
				const file = files.get(key);
				if (!file) throw new Error(`no ${key}`);
				return { body: new Response(new Uint8Array(file)).body! };
			},
		},
	},
};

const get = (path: string, icons = favicon()) =>
	icons.icons({
		request: new Request(`https://site.test${path}`),
		locals,
	} as never) as Promise<Response>;

beforeAll(async () => {
	files.set(
		"icon.png",
		new Uint8Array(
			await render(<div style={{ width: 8, height: 8, background: "red" }} />, {
				width: 8,
				height: 8,
			}),
		),
	);
});

describe("versions", () => {
	it("carry the media ID and change with the iOS icon's background", async () => {
		const white = await favicon().links();
		const green = await favicon({ appleTouchBackground: "#2e6848" }).links();
		expect(white.map((link) => link.href)).toEqual([
			expect.stringMatching(/^\/icons\/icon-32\.png\?v=media-1\.\w+$/),
			expect.stringMatching(/^\/icons\/apple-touch-icon\.png\?v=media-1\.\w+$/),
		]);
		expect(green[1]!.href).not.toBe(white[1]!.href);
		expect(await favicon({ appleTouchBackground: "#ffffff" }).links()).toEqual(white);
	});

	it("are the same in the links and the manifest", async () => {
		const icons = favicon();
		const [link] = await icons.links();
		const [manifest] = await icons.manifestIcons();
		expect(new URL(manifest!.src, "https://site.test").searchParams.get("v")).toBe(
			new URL(link!.href, "https://site.test").searchParams.get("v"),
		);
	});

	it("cache the current icon for a year, one of another version for a minute and one without for a day", async () => {
		const icons = favicon({ appleTouchBackground: "#2e6848" });
		const [, apple] = await icons.links();
		const current = await get(apple!.href, icons);
		expect(current.status).toBe(200);
		expect(current.headers.get("cache-control")).toContain("immutable");
		// The new URL, answered by the version of the site before the change.
		const other = await get(apple!.href, favicon());
		expect(other.status).toBe(200);
		expect(other.headers.get("cache-control")).toBe("public, max-age=60");
		const unversioned = await get("/icons/apple-touch-icon.png", icons);
		expect(unversioned.headers.get("cache-control")).toBe("public, max-age=86400");
	});
});
