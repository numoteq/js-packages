import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { Config, Context, Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import { Kdf, Mac, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ReactElement } from "react";
import { measure, render } from "takumi-js";

import { astroRuntime } from "./internal/astro.js";
import { type FallbackFont, Fonts } from "./internal/fonts.js";
import { type Media, storageKey } from "./internal/media.js";
import {
	Assets,
	MediaStorage,
	type MediaUnavailable,
	ONE_DAY,
	ONE_MINUTE,
	causeMessage,
	edgeCached,
	notFound,
	takumi,
	workerConfig,
} from "./internal/platform.js";

export type { FallbackFont } from "./internal/fonts.js";
export type { Media } from "./internal/media.js";

/**
 * What a page's card shows that differs from page to page, such as a title, a badge or a category:
 * the site's own interface of strings, with optional keys for what not every page has. The URL
 * carries them signed and the card gets them back.
 */
export type SocialImageParams<P> = { readonly [K in keyof P]: string | undefined };

/** The params a page gives `url()`: an optional param may also be null, and is then left out. */
export type SocialImageInput<P> = {
	readonly [K in keyof P]: undefined extends P[K] ? P[K] | null : P[K];
};

/** How `fit` sizes a text. */
export interface FitOptions {
	readonly text: string;
	/**
	 * The text as the card draws it at a size, unclamped and without its own width: the box sets it.
	 * Its line height should be relative to the size, as a unitless `lineHeight` is.
	 */
	readonly draw: (text: string, size: number) => ReactElement;
	/** The room the card leaves the text, in px. */
	readonly box: { readonly width: number; readonly height: number };
	/** Default 4. Past it at the smallest size, the card should clamp the text. */
	readonly maxLines?: number;
	/** Smallest and largest font size in px; default 48 to 96. */
	readonly sizes?: readonly [number, number];
}

/** What the site's card gets. */
export interface CardContext<P> {
	readonly params: P;
	/**
	 * The largest size in `sizes` at which the text fits the box in `maxLines`, measured by Takumi
	 * with the site's fonts. The longest word caps it, so no word breaks, unless one does not fit even
	 * at the smallest size (a URL).
	 */
	readonly fit: (options: FitOptions) => Promise<number>;
	/**
	 * The `src` of an `<img>` in the card for an image field's value or a media setting
	 * (`settings.favicon`), read from EmDash's storage; null without a stored file. An image Takumi
	 * cannot decode is logged and left out of the card.
	 */
	readonly media: (value: Media | null | undefined) => Promise<string | null>;
}

/** The site's card for a page's params; null when it has none, which answers 404. */
export type Card<P> = (context: CardContext<P>) => Promise<ReactElement | null>;

export interface SocialImageOptions {
	/** The site's compiled stylesheet, e.g. `import css from "@/styles/global.css?inline"`. */
	readonly css: string;
	/** Fonts for characters the site's fonts lack, such as emoji; loaded only when a text needs them. */
	readonly fallbackFonts?: ReadonlyArray<FallbackFont>;
	/** The route that serves the image; default `/social-image.png`. */
	readonly path?: string;
	/** Default 1200 × 630. */
	readonly width?: number;
	readonly height?: number;
}

export interface SocialImage<P> {
	/** The handler of the image route, drawing the site's card. */
	readonly route: (card: Card<P>) => APIRoute;
	/**
	 * The signed path of a page's image, or null when the Worker has no `EMDASH_ENCRYPTION_KEY` or no
	 * `CF_VERSION_METADATA` binding. Only this server can make one, so nobody can render their own
	 * text under the site's name.
	 */
	readonly url: (params: SocialImageInput<P>) => Promise<string | null>;
	readonly width: number;
	readonly height: number;
}

/** The URL is not one this server signed. */
class InvalidUrl extends Schema.TaggedError<InvalidUrl>()("EmdashKit.InvalidUrl", {}) {}

/** The Worker has no `EMDASH_ENCRYPTION_KEY` or no version metadata, so it has no images. */
class Unavailable extends Schema.TaggedError<Unavailable>()("EmdashKit.SocialImageUnavailable", {
	reason: Schema.String,
}) {}

/** The site's card threw. */
class CardFailed extends Schema.TaggedError<CardFailed>()("EmdashKit.CardFailed", {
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

interface VersionMetadata {
	readonly id?: string;
}

/**
 * The ID of the deployed Worker version (`CF_VERSION_METADATA`), which goes into every image URL:
 * a deploy changes the card's code, styles or fonts, and its new URLs pass every cache. Locally
 * Miniflare gives each start a new ID.
 */
class DeployVersion extends Context.Service<
	DeployVersion,
	{ readonly id: Effect.Effect<string, Unavailable> }
>()("@numoteq/emdash-kit/social-image/deploy-version") {
	static readonly layer = Layer.effect(
		DeployVersion,
		Effect.gen(function* () {
			const id = (env.CF_VERSION_METADATA as VersionMetadata | undefined)?.id;
			if (!id) {
				yield* Effect.logError(
					"the Worker has no CF_VERSION_METADATA binding (bindings.versionMetadata()): pages go without a social image",
				);
			}
			return {
				id: id
					? Effect.succeed(id)
					: Effect.fail(new Unavailable({ reason: "no CF_VERSION_METADATA binding" })),
			};
		}),
	);
}

/** Query keys of the URL itself; params cannot use them. */
const RESERVED = new Set(["v", "s"]);

/** The params as the signature covers them: those with a value, sorted by key. */
const canonical = (params: object): ReadonlyArray<readonly [string, string]> =>
	Object.entries(params)
		.filter((entry): entry is [string, string] => typeof entry[1] === "string")
		.toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

/** What a signature covers: the version and the params. */
const payload = (version: string, params: ReadonlyArray<readonly [string, string]>) =>
	encoder.encode(JSON.stringify([version, params]));

/**
 * The image a share of a page shows, drawn from the site's card. `P` is the card's params, the
 * interface the card exports, so `url()` and `route()` agree on them.
 */
export function socialImage<P extends SocialImageParams<P>>(
	options: SocialImageOptions,
): SocialImage<P> {
	const path = options.path ?? "/social-image.png";
	const width = options.width ?? 1200;
	const height = options.height ?? 630;

	const layer = Layer.mergeAll(Signer.layer, DeployVersion.layer).pipe(
		Layer.provideMerge(Fonts.layer(options.fallbackFonts ?? [])),
		Layer.provideMerge(Assets.layer),
	);
	const runtime = astroRuntime(layer);

	const takumiOptions = Effect.gen(function* () {
		const fonts = yield* Fonts;
		return {
			css: `${fonts.variables}\n${options.css}`,
			fonts: [...(yield* fonts.faces)],
			loadFallbacks: fonts.fallback,
			emoji: false as const,
		};
	});

	const fit = Effect.fn("SocialImage.fit")(function* ({
		text,
		draw,
		box,
		maxLines = 4,
		sizes = [48, 96],
	}: FitOptions) {
		const shared = yield* takumiOptions;
		const [min, max] = sizes;
		// The longest word, on one line at the largest size: its width caps the size, so it stays
		// whole, and its height is one line, which scales with the size. A word too long even at the
		// smallest size (a URL) breaks instead.
		const longest = text.split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), "");
		const word = yield* takumi("social image text", () =>
			measure(
				<div style={{ display: "flex", whiteSpace: "nowrap" }}>{draw(longest || " ", max)}</div>,
				shared,
			),
		);
		const line = (word.height ?? 0) / max;
		const fits = (size: number) =>
			takumi("social image text", () =>
				measure(
					<div style={{ display: "flex", width: box.width }}>{draw(text, size)}</div>,
					shared,
				),
			).pipe(
				// The pixel covers rounding of the line boxes.
				Effect.map(
					({ height: h = Infinity }) => h <= Math.min(box.height, maxLines * size * line + 1),
				),
			);
		const cap = Math.floor((box.width * max) / Math.max(word.width ?? 0, 1));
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
	const draw = Effect.fn("SocialImage.draw")(function* (card: Card<P>, params: P) {
		const run = Effect.runPromiseWith(yield* Effect.context<Fonts | MediaStorage>());
		const shared = yield* takumiOptions;
		let unreadable: MediaUnavailable | undefined;
		const read = (key: string) =>
			Effect.flatMap(MediaStorage, (storage) => storage.read(key)).pipe(
				Effect.tapError((error) => Effect.sync(() => (unreadable = error))),
			);
		const build = (withMedia: boolean) => {
			// Takumi gets the files by name: a data: URI it cannot decode it would leave out without a word.
			const images = new Map<string, Uint8Array>();
			return Effect.tryPromise({
				try: () =>
					card({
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
				catch: (cause) => unreadable ?? new CardFailed({ cause }),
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
		const built = yield* build(true);
		if (Option.isNone(built)) return Option.none<Uint8Array>();
		// The images are decoration: a damaged upload costs the card its images, not the card.
		const png = yield* paint(built.value).pipe(
			Effect.catchTag("EmdashKit.RenderFailed", (error) =>
				built.value.images.size > 0
					? Effect.logError(
							`social image drawn without its media, which Takumi cannot draw: ${causeMessage(error.cause)}`,
						).pipe(
							Effect.andThen(build(false)),
							Effect.flatMap(Option.match({ onNone: () => Effect.fail(error), onSome: paint })),
						)
					: Effect.fail(error),
			),
		);
		return Option.some(new Uint8Array(png));
	});

	const url = Effect.fn("SocialImage.url")(function* (params: SocialImageInput<P>) {
		const reserved = Object.keys(params).filter((key) => RESERVED.has(key));
		if (reserved.length > 0) {
			return yield* Effect.die(new Error(`social image params cannot use ${reserved.join(", ")}`));
		}
		const entries = canonical(params);
		const version = yield* (yield* DeployVersion).id;
		const signature = yield* (yield* Signer).sign(payload(version, entries));
		const query = new URLSearchParams(entries.map(([key, value]) => [key, value]));
		query.set("v", version);
		query.set("s", signature);
		return `${path}?${query}`;
	});

	const app = (card: Card<P>) =>
		Effect.gen(function* () {
			const request = yield* HttpServerRequest.HttpServerRequest;
			const query = [...new URL(request.url, "http://site").searchParams];
			const keys = query.map(([key]) => key);
			if (new Set(keys).size !== keys.length) return yield* new InvalidUrl();
			const { v, s, ...params } = Object.fromEntries(query);
			if (!v || !s) return yield* new InvalidUrl();
			// Any param changed, added or left out breaks the signature.
			if (!(yield* (yield* Signer).verify(payload(v, canonical(params)), s))) {
				return yield* new InvalidUrl();
			}
			// A URL of another version is drawn by this one: its params are ones this site signed.
			const png = yield* draw(card, params as P);
			if (Option.isNone(png)) return notFound();
			const version = yield* (yield* DeployVersion).id.pipe(Effect.orElseSucceed(() => undefined));
			// A day: what the card reads besides its params (the site name, a logo) shows in new shares
			// within it. A deploy gives every image a new URL at once; under a URL
			// of another version this one's drawing stays for a minute only.
			return HttpServerResponse.uint8Array(png.value, {
				contentType: "image/png",
				headers: { "cache-control": v === version ? ONE_DAY : ONE_MINUTE },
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
				"EmdashKit.CardFailed": (error) =>
					Effect.logError(`social image: the card threw: ${causeMessage(error.cause)}`).pipe(
						Effect.as(HttpServerResponse.empty({ status: 500 })),
					),
			}),
			edgeCached,
		);

	return {
		route: (card) => runtime.route(app(card)),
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
