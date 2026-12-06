import type { APIRoute } from "astro";
import { Config, Context, Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import { Digest, Kdf, Mac, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ReactElement } from "react";
import { measure, render } from "takumi-js";

import { astroRuntime } from "./internal/astro.js";
import { type FallbackFont, Fonts } from "./internal/fonts.js";
import { type Media, storageKey } from "./internal/media.js";
import {
	Assets,
	IMMUTABLE,
	MediaStorage,
	type MediaUnavailable,
	causeMessage,
	edgeCached,
	notFound,
	takumi,
	workerConfig,
} from "./internal/platform.js";

export type { FallbackFont } from "./internal/fonts.js";
export type { Media } from "./internal/media.js";

/**
 * What a page's image says, as the page gives it to `url()`: any strings the card draws, such as a
 * title, a badge or a category. The URL carries them signed, and the route gets them back.
 */
export type SocialImageParams = Readonly<Record<string, string>>;

/** The params a page gives `url()`; a param without a value is left out. */
export type SocialImageInput = Readonly<Record<string, string | null | undefined>>;

/** How `fit` sizes a text. */
export interface FitOptions {
	readonly text: string;
	/** The text as the card draws it at a size, unclamped and without its own width: the box sets it. */
	readonly draw: (text: string, size: number) => ReactElement;
	/** The room the card leaves the text, in px. */
	readonly box: { readonly width: number; readonly height: number };
	/** The text's line height as a multiple of its size. */
	readonly lineHeight: number;
	/** Default 4. Past it at the smallest size, the card should clamp the text. */
	readonly maxLines?: number;
	/** Smallest and largest font size in px; default 48 to 96. */
	readonly sizes?: readonly [number, number];
}

/** What the site's route gets to build its card. */
export interface CardContext {
	readonly params: SocialImageParams;
	/**
	 * The largest size in `sizes` at which the text fits the box in `maxLines`, measured by Takumi
	 * with the site's fonts. The longest word caps it, so no word breaks, unless one does not fit even
	 * at the smallest size (a URL).
	 */
	readonly fit: (options: FitOptions) => Promise<number>;
	/**
	 * The `src` of an `<img>` in the card for an image field's value or a media setting
	 * (`settings.favicon`), read from EmDash's storage; null without a stored file. An image Takumi
	 * cannot decode is logged and the card is built again with every `media()` null.
	 */
	readonly media: (value: Media | null | undefined) => Promise<string | null>;
}

/** The site's card for a page's params; null when it has none, which answers 404. */
export type CardBuilder = (context: CardContext) => Promise<ReactElement | null>;

export interface SocialImageOptions {
	/** The site's compiled stylesheet, e.g. `import css from "@/styles/global.css?inline"`. */
	readonly css: string;
	/** The card module's source (`?raw`), so editing the card gives every image a new URL. */
	readonly source: string;
	/** Fonts for characters the site's fonts lack, such as emoji; loaded only when a text needs them. */
	readonly fallbackFonts?: ReadonlyArray<FallbackFont>;
	/**
	 * What the card draws besides its params, such as the site name and the IDs of its images. A
	 * change gives every image a new URL. Runs for every page, so it should read what EmDash caches
	 * for the request.
	 */
	readonly version?: () => Promise<string>;
	/** The route that serves the image; default `/social-image.png`. */
	readonly path?: string;
	/** Default 1200 × 630. */
	readonly width?: number;
	readonly height?: number;
}

export interface SocialImage {
	/** The handler of the image route, drawing the card `build` returns. */
	readonly route: (build: CardBuilder) => APIRoute;
	/**
	 * The signed path of a page's image, or null when the params are all empty or the site has no
	 * `EMDASH_ENCRYPTION_KEY`. Only this server can make one, so nobody can render their own text
	 * under the site's name.
	 */
	readonly url: (params: SocialImageInput) => Promise<string | null>;
	readonly width: number;
	readonly height: number;
}

/** The URL is not one this server signed for the current version and params. */
class InvalidUrl extends Schema.TaggedError<InvalidUrl>()("EmdashKit.InvalidUrl", {}) {}

/** The site has no `EMDASH_ENCRYPTION_KEY`, so it has no images. */
class Unavailable extends Schema.TaggedError<Unavailable>()("EmdashKit.SocialImageUnavailable", {
	reason: Schema.String,
}) {}

/** The site's `version` or card builder threw. */
class SiteFailed extends Schema.TaggedError<SiteFailed>()("EmdashKit.SiteFailed", {
	what: Schema.String,
	cause: Schema.Defect(),
}) {}

const encoder = new TextEncoder();
// The derived key is for this purpose only; EmDash encrypts plugin secrets with the key itself.
const KEY_INFO = encoder.encode("@numoteq/emdash-kit/social-image");

/** HMAC over an image's params and version, with a key derived from EmDash's encryption key. */
class Signer extends Context.Service<
	Signer,
	{
		readonly sign: (data: Uint8Array) => Effect.Effect<string, Unavailable>;
		readonly verify: (data: Uint8Array, signature: string) => Effect.Effect<boolean, Unavailable>;
	}
>()("@numoteq/emdash-kit/social-image/signer") {
	static readonly layer = Layer.effect(
		Signer,
		Effect.gen(function* () {
			const kdf = yield* Kdf.Kdf;
			const mac = yield* Mac.Mac;
			const secret = yield* Config.option(Config.Redacted("EMDASH_ENCRYPTION_KEY")).pipe(
				Effect.orElseSucceed(() => Option.none()),
			);
			const key = yield* Option.match(secret, {
				onNone: () =>
					Effect.logWarning(
						"EMDASH_ENCRYPTION_KEY is not set: pages go without a social image",
					).pipe(Effect.as(Option.none<Mac.Key>())),
				onSome: (value) =>
					Effect.gen(function* () {
						// Rotation prepends the new key; the first one signs.
						const [primary = ""] = Redacted.value(value).split(",");
						const bytes = yield* kdf.derive(Kdf.hkdfSha256, encoder.encode(primary), {
							salt: new Uint8Array(),
							info: KEY_INFO,
							length: 32,
						});
						return Option.some<Mac.Key>(yield* Mac.key(Mac.hmacSha256, bytes));
					}).pipe(Effect.orDie),
			});
			const withKey: Effect.Effect<Mac.Key, Unavailable> = Option.match(key, {
				onNone: () => Effect.fail(new Unavailable({ reason: "no EMDASH_ENCRYPTION_KEY" })),
				onSome: (value) => Effect.succeed(value),
			});
			return {
				sign: (data) =>
					withKey.pipe(
						Effect.flatMap((value) => Effect.orDie(mac.sign(value, data))),
						Effect.map(Hex.encode),
					),
				verify: (data, signature) =>
					withKey.pipe(
						Effect.flatMap((value) => {
							const tag = Hex.decode(signature);
							return Result.isSuccess(tag)
								? Effect.orDie(mac.verify(value, tag.success, data))
								: Effect.succeed(false);
						}),
					),
			};
		}),
	).pipe(
		Layer.provide([
			Kdf.layerWebCrypto,
			Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto)),
		]),
		Layer.provide(workerConfig),
	);
}

/** The part of the version the kit draws with: the card's source, the stylesheet and the fonts. */
class Design extends Context.Service<Design, { readonly hash: string }>()(
	"@numoteq/emdash-kit/social-image/design",
) {
	static layer(
		options: Pick<SocialImageOptions, "source" | "css">,
	): Layer.Layer<Design, never, Fonts> {
		return Layer.effect(
			Design,
			Effect.gen(function* () {
				const digest = yield* Digest.Digest;
				const fonts = yield* Fonts;
				const text = [options.source, options.css, fonts.fingerprint].join("\0");
				return { hash: yield* digest.digestHex(Digest.sha256, encoder.encode(text)) };
			}),
		).pipe(Layer.provide(Digest.layerWebCrypto));
	}
}

/** Query keys of the URL itself; params cannot use them. */
const RESERVED = new Set(["v", "s"]);

/** The params as the signature covers them: trimmed, the empty ones left out, sorted by key. */
const canonical = (params: SocialImageInput): ReadonlyArray<readonly [string, string]> =>
	Object.entries(params)
		.map(([key, value]) => [key, value?.trim() ?? ""] as const)
		.filter(([, value]) => value !== "")
		.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** What a signature covers: the version and the params. */
const payload = (version: string, params: ReadonlyArray<readonly [string, string]>) =>
	encoder.encode(JSON.stringify([version, params]));

export function socialImage(options: SocialImageOptions): SocialImage {
	const path = options.path ?? "/social-image.png";
	const width = options.width ?? 1200;
	const height = options.height ?? 630;

	const layer = Layer.mergeAll(Signer.layer, Design.layer(options), Digest.layerWebCrypto).pipe(
		Layer.provideMerge(Fonts.layer(options.fallbackFonts ?? [])),
		Layer.provideMerge(Assets.layer),
	);
	const runtime = astroRuntime(layer);

	const siteVersion = Effect.tryPromise({
		try: async () => (options.version ? await options.version() : ""),
		catch: (cause) => new SiteFailed({ what: "version", cause }),
	});

	/** The image version: the design and the site's version. */
	const version = Effect.gen(function* () {
		const { hash } = yield* Design;
		const site = yield* siteVersion;
		const digest = yield* Digest.Digest;
		const text = encoder.encode(`${hash}\0${site}`);
		return (yield* digest.digestHex(Digest.sha256, text)).slice(0, 12);
	});

	const takumiOptions = Effect.gen(function* () {
		const fonts = yield* Fonts;
		return {
			css: `${fonts.variables}\n${options.css}`,
			fonts: [...(yield* fonts.faces)],
			loadFallbackFonts: fonts.fallback,
			emoji: "from-font" as const,
		};
	});

	const fit = Effect.fn("SocialImage.fit")(function* ({
		text,
		draw,
		box,
		lineHeight,
		maxLines = 4,
		sizes = [48, 96],
	}: FitOptions) {
		const shared = yield* takumiOptions;
		const [min, max] = sizes;
		const fits = (size: number) =>
			takumi("social image text", () =>
				measure(
					<div style={{ display: "flex", width: box.width }}>{draw(text, size)}</div>,
					shared,
				),
			).pipe(
				// The pixel covers rounding of the line boxes.
				Effect.map(
					({ height: h = Infinity }) => h <= Math.min(box.height, maxLines * size * lineHeight + 1),
				),
			);
		// The longest word stays whole: its width grows with the size, so it caps the size. A word too
		// long even at the smallest size (a URL) breaks instead.
		const longest = text.split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), "");
		const { width: word = 0 } = yield* takumi("social image text", () =>
			measure(
				<div style={{ display: "flex", whiteSpace: "nowrap" }}>{draw(longest, max)}</div>,
				shared,
			),
		);
		const cap = Math.floor((box.width * max) / Math.max(word, 1));
		let low = min;
		let high = cap >= min ? Math.min(max, cap) : max;
		if (yield* fits(high)) return high;
		if (!(yield* fits(low))) return low;
		while (high - low > 1) {
			const size = Math.floor((low + high) / 2);
			if (yield* fits(size)) low = size;
			else high = size;
		}
		return low;
	});

	/** The site's card for the params as a PNG; none when the site has no card for them. */
	const draw = Effect.fn("SocialImage.draw")(function* (
		build: CardBuilder,
		params: SocialImageParams,
	) {
		const run = Effect.runPromiseWith(yield* Effect.context<Fonts | MediaStorage>());
		const shared = yield* takumiOptions;
		let unreadable: MediaUnavailable | undefined;
		const read = (key: string) =>
			Effect.flatMap(MediaStorage, (storage) => storage.read(key)).pipe(
				Effect.tapError((error) => Effect.sync(() => (unreadable = error))),
			);
		const card = (withMedia: boolean) => {
			// Takumi gets the files by name: a data: URI it cannot decode it would leave out without a word.
			const images = new Map<string, Uint8Array>();
			return Effect.tryPromise({
				try: () =>
					build({
						params,
						fit: (fitOptions) => run(fit(fitOptions)),
						media: async (value) => {
							const key = withMedia ? storageKey(value) : undefined;
							if (!key) return null;
							const src = `media:${key}`;
							images.set(src, await run(read(key)));
							return src;
						},
					}),
				// Storage that does not answer fails the image without caching it, so the next request tries again.
				catch: (cause) => unreadable ?? new SiteFailed({ what: "the card", cause }),
			}).pipe(
				Effect.map((element) => (element ? Option.some({ element, images }) : Option.none())),
			);
		};
		const paint = ({
			element,
			images,
		}: {
			element: ReactElement;
			images: Map<string, Uint8Array>;
		}) =>
			takumi("social image", () =>
				render(element, {
					...shared,
					width,
					height,
					images: [...images].map(([src, data]) => ({ src, data })),
				}),
			);
		const built = yield* card(true);
		if (Option.isNone(built)) return Option.none<Uint8Array>();
		// The images are decoration: a damaged upload costs the card its images, not the card.
		const png = yield* paint(built.value).pipe(
			Effect.catchTag("EmdashKit.RenderFailed", (error) =>
				built.value.images.size > 0
					? Effect.logError(
							`social image drawn without its media, which Takumi cannot draw: ${causeMessage(error.cause)}`,
						).pipe(
							Effect.andThen(card(false)),
							Effect.flatMap(Option.match({ onNone: () => Effect.fail(error), onSome: paint })),
						)
					: Effect.fail(error),
			),
		);
		return Option.some(new Uint8Array(png));
	});

	const url = Effect.fn("SocialImage.url")(function* (params: SocialImageInput) {
		const reserved = Object.keys(params).filter((key) => RESERVED.has(key));
		if (reserved.length > 0) {
			return yield* Effect.die(new Error(`social image params cannot use ${reserved.join(", ")}`));
		}
		const entries = canonical(params);
		if (entries.length === 0) return null;
		const current = yield* version;
		const signature = yield* (yield* Signer).sign(payload(current, entries));
		const query = new URLSearchParams(entries.map(([key, value]) => [key, value]));
		query.set("v", current);
		query.set("s", signature);
		return `${path}?${query}`;
	});

	const app = (build: CardBuilder) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest;
			const query = [...new URL(request.url, "http://site").searchParams];
			const keys = query.map(([key]) => key);
			if (new Set(keys).size !== keys.length) return yield* new InvalidUrl();
			const { v, s, ...params } = Object.fromEntries(query);
			if (!v || !s) return yield* new InvalidUrl();
			const entries = canonical(params);
			// Only what url() makes: trimmed, nothing empty, so one image has one URL.
			if (entries.length !== keys.length - 2) return yield* new InvalidUrl();
			if (entries.some(([key, value]) => params[key] !== value)) return yield* new InvalidUrl();
			if (!(yield* (yield* Signer).verify(payload(v, entries), s))) return yield* new InvalidUrl();
			// A URL signed for an earlier version still names params this site made: a share made before
			// a change, or a page rendered by an isolate a moment behind. It leads to the current image.
			if (v !== (yield* version)) {
				const current = yield* url(params);
				if (!current) return yield* new InvalidUrl();
				return HttpServerResponse.redirect(current, {
					status: 302,
					headers: { "cache-control": "no-store" },
				});
			}
			const png = yield* draw(build, params);
			if (Option.isNone(png)) return notFound();
			return HttpServerResponse.uint8Array(png.value, {
				contentType: "image/png",
				headers: { "cache-control": IMMUTABLE },
			});
		}).pipe(
			Effect.catchTags({
				"EmdashKit.InvalidUrl": () => Effect.succeed(notFound()),
				"EmdashKit.SocialImageUnavailable": () => Effect.succeed(notFound()),
				"EmdashKit.AssetUnavailable": (error) =>
					Effect.logError(`social image: ${error.path} answered ${error.status}`).pipe(
						Effect.as(HttpServerResponse.empty({ status: 500 })),
					),
				"EmdashKit.MediaUnavailable": (error) =>
					Effect.logError(`social image: media ${error.key} unreadable`).pipe(
						Effect.as(HttpServerResponse.empty({ status: 500 })),
					),
				"EmdashKit.RenderFailed": (error) =>
					Effect.logError(`${error.what} failed: ${causeMessage(error.cause)}`).pipe(
						Effect.as(HttpServerResponse.empty({ status: 500 })),
					),
				"EmdashKit.SiteFailed": (error) =>
					Effect.logError(`social image: ${error.what} threw: ${causeMessage(error.cause)}`).pipe(
						Effect.as(HttpServerResponse.empty({ status: 500 })),
					),
			}),
			edgeCached,
		);

	return {
		route: (build) => runtime.route(app(build)),
		url: (params) =>
			runtime.run(
				url(params).pipe(
					Effect.catchTag("EmdashKit.SocialImageUnavailable", () => Effect.succeed(null)),
				),
			),
		width,
		height,
	};
}
