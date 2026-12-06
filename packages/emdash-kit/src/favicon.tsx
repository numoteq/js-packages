import type { APIRoute } from "astro";
import { Effect, Layer, Option, Schema } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import { render } from "takumi-js";

import { astroRuntime } from "./internal/astro.js";
import type { ImageSource } from "./internal/image.js";
import {
	IMMUTABLE,
	MediaStorage,
	ONE_DAY,
	type SiteSettings,
	causeMessage,
	edgeCached,
	notFound,
	siteSettings,
	takumi,
} from "./internal/platform.js";

export type { ImageSource } from "./internal/image.js";

export interface FaviconOptions {
	/** Where the site serves `icons/[file].ts`; default `/icons`. */
	readonly path?: string;
	/** Behind the iOS icon, which turns transparency black; default white. */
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
	/** The admin's favicon, for a social image to show. */
	readonly icon: ImageSource;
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
// The upload the derived icons are drawn from; smaller ones blur.
const MIN_SOURCE = 512;

/** The admin has no favicon (Settings > General). */
class MissingFavicon extends Schema.TaggedError<MissingFavicon>()("EmdashKit.MissingFavicon", {}) {}

interface Source {
	readonly key: string;
	readonly version: string;
	readonly width: number | undefined;
	readonly height: number | undefined;
}

/**
 * The favicon from Settings > General. Its storage key is the last segment of its URL, which holds
 * for EmDash's own media route and for a public bucket URL. The media ID is its version: a new
 * upload is a new ID, while "Replace" keeps it and shows within the day the unversioned URLs keep.
 */
const sourceOf = (settings: SiteSettings): Option.Option<Source> => {
	const setting = settings.favicon;
	const key = setting?.url?.split("?")[0]?.split("/").pop();
	return setting?.mediaId && key
		? Option.some({ key, version: setting.mediaId, width: setting.width, height: setting.height })
		: Option.none();
};

const source = siteSettings.pipe(Effect.map(sourceOf));

const bytesOf = (found: Source) =>
	Effect.flatMap(MediaStorage, (storage) => storage.read(found.key));

export function favicon(options: FaviconOptions = {}): Favicon {
	const path = options.path ?? "/icons";
	const background = options.appleTouchBackground ?? "#ffffff";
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
		return { image: new Uint8Array(image), version: found.value.version };
	});

	const serve = (spec: IconSpec) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest;
			const requested = new URL(request.url, "http://site").searchParams.get("v");
			const { image, version } = yield* draw(spec);
			return HttpServerResponse.uint8Array(image, {
				contentType: spec.format === "ico" ? "image/x-icon" : "image/png",
				headers: { "cache-control": requested === version ? IMMUTABLE : ONE_DAY },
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
							onSome: ({ version }) => [
								{
									rel: "icon",
									type: "image/png",
									sizes: "32x32",
									href: href("icon-32.png", version),
								},
								{ rel: "apple-touch-icon", href: href("apple-touch-icon.png", version) },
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
							onSome: ({ version }) =>
								[192, 512].map((size) => ({
									src: href(`icon-${size}.png`, version),
									sizes: `${size}x${size}`,
									type: "image/png",
								})),
						}),
					),
				),
			),
		icon: {
			version: source.pipe(Effect.map(Option.map(({ version }) => version))),
			bytes: source.pipe(
				Effect.flatMap(
					Option.match({
						onNone: () => Effect.succeedNone,
						onSome: (found) => bytesOf(found).pipe(Effect.map(Option.some)),
					}),
				),
			),
		},
	};
}
