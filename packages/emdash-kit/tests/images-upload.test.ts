import { createRequire } from "node:module";

import type { APIContext } from "astro";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_INPUT_BYTES, onRequest, UPLOAD_ROLE } from "../src/images/middleware.js";

const UPLOAD = "/_emdash/api/media";
const contributor = { user: { role: 20 } };

const ascii = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const file = (bytes: string, name: string, type = "") => {
	const rest = new Uint8Array(5000).fill(7);
	return new File([ascii(bytes), rest], name, { type });
};
/** The first box of a HEIF or MP4 file: its size, the main brand, a version and the others. */
const ftyp = (main: string, ...others: string[]) =>
	`\0\0\0${String.fromCharCode(16 + 4 * others.length)}ftyp${main}\0\0\0\0${others.join("")}`;

const HEIC = ftyp("heic", "mif1", "MiHB", "miaf", "heic", "tmap");
const JPEG = "\xff\xd8\xff\xe0\0\x10JFIF";
const TIFF = "II*\0\x08\0\0\0";
const BIG_ENDIAN_TIFF = "MM\0*\0\0\0\x08";

/** Stands in for Cloudflare: what it was given, and the JPEG it returned. */
const converted: Array<{ input: Uint8Array; options: unknown }> = [];
let fail = false;
beforeEach(() => {
	env.IMAGES = {
		input: (image: ReadableStream) => ({
			output: async (options: unknown) => {
				const input = new Uint8Array(await new Response(image).arrayBuffer());
				if (fail) throw new Error("IMAGES_TRANSFORM_ERROR 9412");
				converted.push({ input, options });
				return { response: () => new Response(ascii(`${JPEG}converted`)) };
			},
		}),
	};
});
afterEach(() => {
	converted.length = 0;
	fail = false;
	delete env.IMAGES;
});

/** Sends a request through the middleware; returns what the route gets, or the answer before it. */
async function send(request: Request, routePattern = UPLOAD, locals: unknown = contributor) {
	let received = request;
	const answer = (await onRequest(
		{ request, routePattern, locals } as unknown as APIContext,
		async (rewritten) => {
			if (rewritten) received = rewritten as Request;
			return new Response("route");
		},
	)) as Response;
	return { answer, received, untouched: received === request };
}

/** The admin's multipart upload, as a body of its own so that a test can compare the bytes. */
async function upload(photo: File, fields: Record<string, string | File> = {}) {
	const form = new FormData();
	form.append("file", photo);
	for (const [name, value] of Object.entries(fields)) form.append(name, value);
	const encoded = new Response(form);
	const body = new Uint8Array(await encoded.arrayBuffer());
	const headers = {
		"content-type": encoded.headers.get("content-type")!,
		"content-length": String(body.length),
		"x-emdash-request": "1",
		origin: "https://site.test",
	};
	const request = (sent: BodyInit = body) =>
		new Request(`https://site.test${UPLOAD}`, {
			method: "POST",
			headers,
			body: sent,
			duplex: "half",
		} as RequestInit);
	return { body, request };
}

const announce = (filename: string, contentType: string, size = 5000) =>
	new Request(`https://site.test${UPLOAD}/upload-url`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ filename, contentType, size }),
	});

describe("photo upload", () => {
	it.each([
		["a HEIC, which Windows sends without a type", file(HEIC, "IMG_1.HEIC"), "IMG_1.jpg"],
		["a HEIF of Android", file(ftyp("mif1", "mif1", "heic"), "a.heif", "image/heif"), "a.jpg"],
		["a HEIC somebody named .jpg", file(HEIC, "photo.jpg", "image/jpeg"), "photo.jpg"],
		["a little-endian TIFF", file(TIFF, "scan 2.1.tif", "image/tiff"), "scan 2.1.jpg"],
		["a big-endian TIFF without a type", file(BIG_ENDIAN_TIFF, "scan.TIFF"), "scan.jpg"],
	])("gives EmDash a JPEG in place of %s", async (_, photo, name) => {
		const { request } = await upload(photo);
		const { received } = await send(request());
		const jpeg = (await received.formData()).get("file") as File;
		expect(jpeg).toMatchObject({ name, type: "image/jpeg" });
		expect(await jpeg.bytes()).toEqual(ascii(`${JPEG}converted`));
		expect(converted).toEqual([
			{ input: await photo.bytes(), options: { format: "image/jpeg", quality: 90 } },
		]);
	});

	it("keeps the other fields, and leaves the size to be read from the JPEG", async () => {
		const thumbnail = new File([ascii("\x89PNG")], "thumbnail.png", { type: "image/png" });
		const fields = { width: "3024", height: "4032", thumbnail, folderId: "unfiled", fieldId: "f" };
		const { request } = await upload(file(HEIC, "a.heic"), fields);
		const { received } = await send(request());
		const form = await received.clone().formData();
		expect([...form.keys()].toSorted()).toEqual(["fieldId", "file", "folderId", "thumbnail"]);
		// What Astro and EmDash check a request by came along; what described the old body did not.
		expect(received.headers.get("x-emdash-request")).toBe("1");
		expect(received.headers.get("origin")).toBe("https://site.test");
		expect(received.headers.get("content-length")).toBeNull();
		expect(received.url).toBe(`https://site.test${UPLOAD}`);
	});

	it.each([
		["a JPEG", file(JPEG, "a.jpg", "image/jpeg")],
		["an AVIF", file(ftyp("avif", "mif1", "miaf"), "a.avif", "image/avif")],
		["an AVIF whose main brand is the general one", file(ftyp("mif1", "avif"), "a.avif")],
		["an MP4", file(ftyp("isom", "iso2", "avc1", "mp41"), "a.mp4", "video/mp4")],
		["a MOV", file(ftyp("qt  ", "qt  "), "a.mov", "video/quicktime")],
		["a camera raw, which starts like a TIFF", file(TIFF, "a.dng", "image/x-adobe-dng")],
		["a file shorter than its first box says", new File([ascii("\0\0\0\x20ftyp")], "a.heic")],
		["an empty file", new File([], "a.heic")],
	])("leaves the request with %s as it came", async (_, other) => {
		const { body, request } = await upload(other);
		const { received, untouched } = await send(request());
		expect(untouched).toBe(true);
		expect(received.bodyUsed).toBe(false);
		expect(await received.bytes()).toEqual(body);
		expect(converted).toEqual([]);
	});

	it.each([1, 7, 300])("finds the photo in a body that comes by %i bytes", async (step) => {
		const { body, request } = await upload(file(HEIC, "a.heic"));
		const { received } = await send(request(inChunks(body, step).stream));
		expect((await received.formData()).get("file")).toMatchObject({ name: "a.jpg" });
	});

	it("reads no more of a video than its start before the route does", async () => {
		const { body, request } = await upload(file(ftyp("isom"), "a.mp4", "video/mp4"));
		const { stream, pulled } = inChunks(body, 100);
		const { received } = await send(request(stream));
		expect(pulled()).toBeLessThan(1000);
		expect(await received.bytes()).toEqual(body);
	});

	it("looks for the file only at the start of the upload", async () => {
		const form = new FormData();
		form.append("note", "x".repeat(70_000));
		form.append("file", file(HEIC, "a.heic"));
		const encoded = new Request("https://site.test/", { method: "POST", body: form });
		const request = new Request(encoded, { headers: { "content-length": "76000" } });
		request.headers.set("content-type", encoded.headers.get("content-type")!);
		expect((await send(request)).untouched).toBe(true);
	});

	it("hands EmDash the original where Cloudflare cannot read it", async () => {
		fail = true;
		const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const photo = file(HEIC, "a.heic", "image/heic");
		const { request } = await upload(photo, { width: "10", height: "20" });
		const { received } = await send(request());
		const form = await received.formData();
		expect(form.get("file")).toMatchObject({ name: "a.heic", type: "image/heic" });
		expect(await (form.get("file") as File).bytes()).toEqual(await photo.bytes());
		expect(form.get("width")).toBe("10");
		expect(logged).toHaveBeenCalledOnce();
		logged.mockRestore();
	});

	it.each([
		["nobody signed in", {}],
		["a subscriber", { user: { role: 10 } }],
	])("converts nothing for %s", async (_, locals) => {
		const { request } = await upload(file(HEIC, "a.heic"));
		expect((await send(request(), UPLOAD, locals)).untouched).toBe(true);
		const { answer } = await send(announce("a.heic", ""), `${UPLOAD}/upload-url`, locals);
		expect(answer.status).toBe(200);
		expect(converted).toEqual([]);
	});

	it("asks for the role EmDash asks for", async () => {
		const { resolve } = createRequire(createRequire(import.meta.url).resolve("emdash"));
		const { Permissions } = await import(resolve("@emdash-cms/auth"));
		expect(UPLOAD_ROLE).toBe(Permissions["media:upload"]);
	});

	it("leaves alone what the binding does not take, other routes and a site without it", async () => {
		const { request } = await upload(file(HEIC, "a.heic"));
		const large = request();
		large.headers.set("content-length", String(MAX_INPUT_BYTES * 2));
		const unknown = request();
		unknown.headers.delete("content-length");
		expect((await send(large)).untouched).toBe(true);
		expect((await send(unknown)).untouched).toBe(true);
		expect((await send(request(), "/_emdash/api/import")).untouched).toBe(true);
		delete env.IMAGES;
		expect((await send(request())).untouched).toBe(true);
	});
});

describe("upload address", () => {
	it.each([
		["IMG_1.HEIC", ""],
		["photo", "image/heic"],
		["photo.heif", "application/octet-stream"],
		["scan.tif", "image/tiff"],
	])("sends the admin to the form with %s (%s)", async (name, type) => {
		const { answer } = await send(announce(name, type), `${UPLOAD}/upload-url`);
		// The admin reads the status only; the body has EmDash's shape.
		expect(answer.status).toBe(501);
		expect(await answer.json()).toMatchObject({ error: { code: "NOT_SUPPORTED" } });
	});

	it.each([
		["photo.jpg", "image/jpeg", 5000],
		["photo.avif", "image/avif", 5000],
		["video.mp4", "video/mp4", 5000],
		["too-large.heic", "image/heic", MAX_INPUT_BYTES + 1],
	])("leaves %s (%s, %i bytes) to EmDash", async (name, type, size) => {
		const request = announce(name, type, size);
		const { answer, received } = await send(request, `${UPLOAD}/upload-url`);
		expect(answer.status).toBe(200);
		expect(await received.json()).toEqual({ filename: name, contentType: type, size });
	});

	it("leaves a body that is not JSON to EmDash", async () => {
		const request = new Request("https://site.test/", { method: "POST", body: "{" });
		expect((await send(request, `${UPLOAD}/upload-url`)).answer.status).toBe(200);
	});
});

/** A body that comes in pieces, and how much of it was asked for. */
function inChunks(body: Uint8Array, step: number) {
	let position = 0;
	const stream = new ReadableStream<Uint8Array>({
		pull(controller) {
			if (position >= body.length) return controller.close();
			controller.enqueue(body.slice(position, (position += step)));
		},
	});
	return { stream, pulled: () => position };
}
