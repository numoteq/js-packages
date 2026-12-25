import type { MiddlewareHandler } from "astro";
import { env } from "cloudflare:workers";
import { apiError } from "emdash/api/route-utils";

import {
	isCalledHeic,
	isCalledTiff,
	jpegName,
	latin1,
	needsJpeg,
	START_BYTES,
	type FileStart,
} from "./photo.js";

/** Cloudflare's Images binding, as far as this module uses it. */
interface ImagesBinding {
	input(image: ReadableStream<Uint8Array>): {
		output(options: { format: "image/jpeg"; quality: number }): Promise<{ response(): Response }>;
	};
}

const UPLOAD = "/_emdash/api/media";
/** The role EmDash asks for `media:upload`, contributor. Its routes check the permission again. */
export const UPLOAD_ROLE = 20;
/** The largest image the binding takes. */
export const MAX_INPUT_BYTES = 20 * 1024 * 1024;
/** Room in an upload for its other fields, a thumbnail of 64 px among them. */
const MAX_FIELDS_BYTES = 1024 * 1024;
/** How far into an upload the file has to start. The admin and EmDash's client send it first. */
const MAX_PEEK_BYTES = 64 * 1024;
const FILE_PART = /\r\ncontent-disposition: form-data; name="file"[^]*?\r\n\r\n/i;

/** The start of the `file` part, once enough of the upload is there. */
function fileStart(upload: Uint8Array, complete: boolean): FileStart | undefined {
	const part = FILE_PART.exec(latin1(upload));
	if (!part) return undefined;
	const [header] = part;
	const start = part.index + header.length;
	if (!complete && upload.length < start + START_BYTES) return undefined;
	return {
		bytes: upload.subarray(start, start + START_BYTES),
		name: /filename="([^"]*)"/i.exec(header)?.[1] ?? "",
		type: /content-type: *([^\r]*)/i.exec(header)?.[1] ?? "",
	};
}

async function readStart(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	read = new Uint8Array(),
): Promise<FileStart | undefined> {
	const { done, value = new Uint8Array() } = await reader.read();
	const upload = new Uint8Array(Math.min(read.length + value.length, MAX_PEEK_BYTES));
	upload.set(read);
	upload.set(value.subarray(0, upload.length - read.length), read.length);
	const complete = done || upload.length === MAX_PEEK_BYTES;
	return fileStart(upload, complete) ?? (complete ? undefined : readStart(reader, upload));
}

/**
 * Looks at the uploaded file in a copy of the body that is then let go: the request itself stays
 * unread, and the rest of a video streams through as it came.
 */
async function peek(request: Request): Promise<FileStart | undefined> {
	const reader = request.clone().body?.getReader();
	if (!reader) return undefined;
	try {
		return await readStart(reader);
	} finally {
		// Not awaited: it settles only once the request's own body has been read as well.
		reader.cancel().catch(() => undefined);
	}
}

/**
 * The upload with its photo as a JPEG in full resolution. Cloudflare turns the picture the way its
 * EXIF says and drops the EXIF, the place it was taken included. A photo it cannot read stays as it
 * came, and EmDash refuses it.
 */
async function withJpeg(request: Request, images: ImagesBinding): Promise<Request> {
	const form = await request.formData();
	const photo = form.get("file") as File;
	try {
		const result = await images.input(photo.stream()).output({ format: "image/jpeg", quality: 90 });
		const jpeg = await result.response().blob();
		form.set("file", new File([jpeg], jpegName(photo.name), { type: "image/jpeg" }));
		// EmDash reads the size from the JPEG. The thumbnail, if the browser could draw one, shows the
		// same picture and only gives the blurred placeholder.
		form.delete("width");
		form.delete("height");
	} catch (error) {
		console.error("[emdash-kit] a photo could not be converted to JPEG", error);
	}
	const headers = new Headers(request.headers);
	// Those of the body that came; the new one brings its own boundary.
	headers.delete("content-type");
	headers.delete("content-length");
	return new Request(request.url, {
		method: request.method,
		headers,
		body: form,
		signal: request.signal,
	});
}

/** Whether the admin is about to upload a photo to convert. Only its name and type are known yet. */
async function announcesPhoto(request: Request): Promise<boolean> {
	const body = (await request
		.clone()
		.json()
		.catch(() => null)) as { filename?: unknown; contentType?: unknown; size?: unknown } | null;
	const file = { name: String(body?.filename), type: String(body?.contentType) };
	return Number(body?.size) <= MAX_INPUT_BYTES && (isCalledHeic(file) || isCalledTiff(file));
}

/**
 * Turns HEIC and TIFF photos into JPEG on their way to EmDash, which takes neither. Runs after
 * EmDash's authentication, so only somebody who may upload can make Cloudflare bill a conversion.
 */
export const onRequest: MiddlewareHandler = async ({ request, routePattern, locals }, next) => {
	const images = env.IMAGES as ImagesBinding | undefined;
	const { user } = locals as { user?: { role: number } | null };
	if (request.method !== "POST" || !images || !user || user.role < UPLOAD_ROLE) return next();

	if (routePattern === `${UPLOAD}/upload-url`) {
		if (!(await announcesPhoto(request))) return next();
		// The answer to which the admin sends the file as a form, to the route below.
		return apiError("NOT_SUPPORTED", "Photos to convert are uploaded as a form", 501);
	}
	if (routePattern !== UPLOAD) return next();
	const size = Number(request.headers.get("content-length") ?? NaN);
	if (!(size <= MAX_INPUT_BYTES + MAX_FIELDS_BYTES)) return next();
	const start = await peek(request);
	return start && needsJpeg(start) ? next(await withJpeg(request, images)) : next();
};
