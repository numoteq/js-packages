import type { APIRoute } from "astro";
import { getSiteSettings } from "emdash";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { render } from "takumi-js";

import { astroRuntime } from "./internal/astro.js";
import { storageKey } from "./internal/media.js";
import {
	IMMUTABLE,
	MediaStorage,
	ONE_DAY,
	ONE_MINUTE,
	causeMessage,
	edgeCached,
	notFound,
	takumi,
} from "./internal/platform.js";

export interface FaviconOptions {
	/** Where the site serves `icons/[file].ts`; default `/icons`. */
	readonly path?: string;
	/**
	 * The colour the iOS icon's transparent pixels are filled with, since iOS would show them black;
	 * default white. A favicon drawn as a rounded tile on transparency needs the tile's colour here,
	 * or the corners iOS rounds again show it.
	 */
	readonly appleTouchBackground?: string;
}

/** A `<link>` for the page head. */
export interface IconLink {
	readonly rel: "icon" | "apple-touch-icon";
	readonly href: string;
	readonly type?: string;
	readonly sizes?: string;
}

/** An entry of the web app manifest's `icons`. */
export interface ManifestIcon {
	readonly src: string;
	readonly sizes: string;
	readonly type: string;
}

export interface Favicon {
	/** The handler of `icons/[file].ts`: `icon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`. */
	readonly icons: APIRoute;
	/** The handler of `favicon.ico.ts`, for tools that ask for it without reading the page. */
	readonly ico: APIRoute;
	/** The head links; none when the admin has no favicon. */
	readonly links: () => Promise<ReadonlyArray<IconLink>>;
	/** The manifest's icons; none when the admin has no favicon. */
	readonly manifestIcons: () => Promise<ReadonlyArray<ManifestIcon>>;
}

interface IconSpec {
	readonly size: number;
	readonly format: "png" | "ico";
	readonly opaque?: boolean;
}

const FILES: Record<string, IconSpec> = {
	"icon-32.png": { size: 32, format: "png" },
	"apple-touch-icon.png": { size: 180, format: "png", opaque: true },
	"icon-192.png": { size: 192, format: "png" },
	"icon-512.png": { size: 512, format: "png" },
};
const ICO: IconSpec = { size: 48, format: "ico" };
// Raise it when the kit draws the icons differently: their URLs are cached for a year, so only a new
// URL shows a new drawing.
const DRAWING = 1;
// The upload the derived icons are drawn from; smaller ones blur.
const MIN_SOURCE = 512;

/** The admin has no favicon (Settings > General). */
class MissingFavicon extends Schema.TaggedError<MissingFavicon>()("EmdashKit.MissingFavicon", {}) {}

type SiteSettings = Awaited<ReturnType<typeof getSiteSettings>>;

interface Source {
	readonly key: string;
	readonly mediaId: string;
	readonly width: number | undefined;
	readonly height: number | undefined;
}

/**
 * The favicon from Settings > General. A new upload is a new media ID, while "Replace" keeps it and
 * shows within the day the unversioned URLs keep.
 */
const sourceOf = (settings: SiteSettings): Option.Option<Source> => {
	const setting = settings.favicon;
	const key = storageKey(setting);
	return setting?.mediaId && key
		? Option.some({ key, mediaId: setting.mediaId, width: setting.width, height: setting.height })
		: Option.none();
};

// EmDash caches the settings for the request.
const source = Effect.promise(() => getSiteSettings()).pipe(Effect.map(sourceOf));

/** FNV-1a, to keep what the icons are drawn with short in their URLs. */
const shortHash = (text: string) => {
	let hash = 0x811c9dc5;
	for (const char of new TextEncoder().encode(text)) hash = Math.imul(hash ^ char, 0x01000193);
	return (hash >>> 0).toString(36);
};

const bytesOf = (found: Source) =>
	Effect.flatMap(MediaStorage, (storage) => storage.read(found.key));

export function favicon(options: FaviconOptions = {}): Favicon {
	const path = options.path ?? "/icons";
	const background = options.appleTouchBackground ?? "#ffffff";
	// The icons' version: the upload and how this kit and site draw it.
	const drawing = shortHash(`${DRAWING} ${background}`);
	const versionOf = (found: Source) => `${found.mediaId}.${drawing}`;
	const runtime = astroRuntime(Layer.empty);

	const draw = Effect.fn("Favicon.draw")(function* (spec: IconSpec) {
		const found = yield* source;
		if (Option.isNone(found)) return yield* new MissingFavicon();
		const { width, height } = found.value;
		if (width !== height || (width ?? 0) < MIN_SOURCE) {
			yield* Effect.logWarning(
				`favicon is ${width}×${height}; upload a square PNG or JPEG of ${MIN_SOURCE} px or more`,
			);
		}
		const data = yield* bytesOf(found.value);
		const { size, format } = spec;
		const icon = (
			<div
				style={{
					display: "flex",
					width: size,
					height: size,
					...(spec.opaque ? { background } : {}),
				}}
			>
				<img src="favicon" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
			</div>
		);
		const images = [{ src: "favicon", data }];
		const image = yield* takumi(`favicon ${found.value.key}`, () =>
			format === "ico"
				? render(icon, { width: size, height: size, format, images })
				: render(icon, { width: size, height: size, format, images }),
		);
		return { image: new Uint8Array(image), version: versionOf(found.value) };
	});

	const serve = (spec: IconSpec) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest;
			const requested = new URL(request.url, "http://site").searchParams.get("v");
			const { image, version } = yield* draw(spec);
			const cacheControl =
				requested === null ? ONE_DAY : requested === version ? IMMUTABLE : ONE_MINUTE;
			return HttpServerResponse.uint8Array(image, {
				contentType: spec.format === "ico" ? "image/x-icon" : "image/png",
				headers: { "cache-control": cacheControl },
			});
		}).pipe(
			Effect.catchTags({
				"EmdashKit.MissingFavicon": () => Effect.succeed(notFound()),
				"EmdashKit.MediaUnavailable": (error) =>
					Effect.logError(`favicon ${error.key} unreadable`).pipe(
						Effect.as(HttpServerResponse.empty({ status: 500 })),
					),
				"EmdashKit.RenderFailed": (error) =>
					Effect.logError(
						`${error.what} cannot be drawn; upload it again as a valid PNG or JPEG: ${causeMessage(error.cause)}`,
					).pipe(Effect.as(HttpServerResponse.empty({ status: 500 }))),
			}),
			edgeCached,
		);

	const icons = Effect.gen(function* () {
		const request = yield* HttpServerRequest.HttpServerRequest;
		const file = new URL(request.url, "http://site").pathname.split("/").pop() ?? "";
		const spec = Object.hasOwn(FILES, file) ? FILES[file] : undefined;
		return spec ? yield* serve(spec) : notFound();
	});

	const href = (file: string, version: string) =>
		`${path}/${file}?v=${encodeURIComponent(version)}`;

	return {
		icons: runtime.route(icons),
		ico: runtime.route(serve(ICO)),
		links: () =>
			runtime.run(
				source.pipe(
					Effect.map(
						Option.match({
							onNone: (): ReadonlyArray<IconLink> => [],
							onSome: (found) => [
								{
									rel: "icon",
									type: "image/png",
									sizes: "32x32",
									href: href("icon-32.png", versionOf(found)),
								},
								{
									rel: "apple-touch-icon",
									href: href("apple-touch-icon.png", versionOf(found)),
								},
							],
						}),
					),
				),
			),
		manifestIcons: () =>
			runtime.run(
				source.pipe(
					Effect.map(
						Option.match({
							onNone: (): ReadonlyArray<ManifestIcon> => [],
							onSome: (found) =>
								[192, 512].map((size) => ({
									src: href(`icon-${size}.png`, versionOf(found)),
									sizes: `${size}x${size}`,
									type: "image/png",
								})),
						}),
					),
				),
			),
	};
}
