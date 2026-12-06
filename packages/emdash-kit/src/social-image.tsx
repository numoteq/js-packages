import type { APIRoute } from "astro";
import { Config, Context, Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import { Digest, Kdf, Mac, SecureRandom } from "effect/crypto";
import { Hex } from "effect/encoding";
import { HttpMiddleware, HttpServerRequest, HttpServerResponse } from "effect/http";
import type { ReactElement } from "react";
import { measure, render } from "takumi-js";

import { astroRuntime } from "./internal/astro.js";
import { type FallbackFont, Fonts } from "./internal/fonts.js";
import { type ImageSource, imageBytes, imageVersion } from "./internal/image.js";
import {
	Assets,
	IMMUTABLE,
	causeMessage,
	edgeCached,
	notFound,
	siteSettings,
	takumi,
	workerConfig,
} from "./internal/platform.js";

export type { FallbackFont } from "./internal/fonts.js";
export { type ImageSource, mediaImage } from "./internal/image.js";

/** What a page's image says. */
export interface SocialImageText {
	readonly title: string;
	/** What kind of content it is (a post, a case study); none on a plain page. */
	readonly badge?: string | undefined;
}

/** What the site's card component receives. */
export interface CardProps {
	readonly title: string;
	readonly badge: string | undefined;
	readonly siteName: string;
	/** The `src` of the icon image, or null when the site has none. */
	readonly icon: string | null;
	/** The `src` of the logo image, or null when the site has none. */
	readonly logo: string | null;
	/** The title's font size in px, the largest that fits `title.box`. */
	readonly titleSize: number;
}

/** What the site's title component receives; the card renders the same component. */
export interface TitleProps {
	readonly text: string;
	readonly size: number;
	/** True in the final render: clamp to `maxLines` instead of overflowing. */
	readonly clamp: boolean;
}

export interface SocialImageOptions {
	/** The card, drawn with the site's own classes and tokens. */
	readonly card: (props: CardProps) => ReactElement;
	readonly title: {
		/** The title as the card draws it, without its own width: the box sets it. */
		readonly component: (props: TitleProps) => ReactElement;
		/** The room the card leaves the title, in px. */
		readonly box: { readonly width: number; readonly height: number };
		/** The title's line height as a multiple of its size. */
		readonly lineHeight: number;
		/** Default 4. Past it at the smallest size, the title is clamped. */
		readonly maxLines?: number;
		/** Smallest and largest font size in px; default 48 to 96. */
		readonly sizes?: readonly [number, number];
	};
	/** The site's compiled stylesheet, e.g. `import css from "@/styles/global.css?inline"`. */
	readonly css: string;
	/** The card module's source (`?raw`), so editing the card gives every image a new URL. */
	readonly source: string;
	/** Fonts for characters the site's fonts lack, such as emoji; loaded only when a text needs them. */
	readonly fallbackFonts?: ReadonlyArray<FallbackFont>;
	/** A square mark, such as `favicon.icon`; without it the card has none. */
	readonly icon?: ImageSource;
	/** The site's logo, such as `mediaImage()` of a logo field; without it the card has none. */
	readonly logo?: ImageSource;
	/** The route that serves the image; default `/social-image.png`. */
	readonly path?: string;
	/** Default 1200 × 630. */
	readonly width?: number;
	readonly height?: number;
}

export interface SocialImage {
	/** The handler of the image route. */
	readonly GET: APIRoute;
	/**
	 * The signed path of a page's image, or null when the site has no name or no
	 * `EMDASH_ENCRYPTION_KEY`. Only this server can make one, so nobody can render their own text
	 * with the site's name on it.
	 */
	readonly url: (text: SocialImageText) => Promise<string | null>;
	readonly width: number;
	readonly height: number;
}

/** The URL is not one this server signed for the current design and text. */
class InvalidUrl extends Schema.TaggedError<InvalidUrl>()("EmdashKit.InvalidUrl", {}) {}

/** The site has no `EMDASH_ENCRYPTION_KEY`, or no name, so it has no images. */
class Unavailable extends Schema.TaggedError<Unavailable>()("EmdashKit.SocialImageUnavailable", {
	reason: Schema.String,
}) {}

const encoder = new TextEncoder();
// The derived key is for this purpose only; EmDash encrypts plugin secrets with the key itself.
const KEY_INFO = encoder.encode("@numoteq/emdash-kit/social-image");

/** HMAC over an image's text and version, with a key derived from EmDash's encryption key. */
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

/** The image's version: the card's code, stylesheet and fonts, the site name and its images. */
class Design extends Context.Service<
	Design,
	{ readonly version: Effect.Effect<string, Unavailable> }
>()("@numoteq/emdash-kit/social-image/design") {
	static layer(
		options: Pick<SocialImageOptions, "source" | "css" | "icon" | "logo">,
	): Layer.Layer<Design, never, Fonts> {
		return Layer.effect(
			Design,
			Effect.gen(function* () {
				const digest = yield* Digest.Digest;
				const fonts = yield* Fonts;
				const sha256 = (text: string) => digest.digestHex(Digest.sha256, encoder.encode(text));
				const design = yield* sha256([options.source, options.css, fonts.fingerprint].join("\0"));
				return {
					version: Effect.gen(function* () {
						const settings = yield* siteSettings;
						if (!settings.title) return yield* new Unavailable({ reason: "the site has no name" });
						const { icon, logo } = yield* Effect.all({
							icon: imageVersion(options.icon),
							logo: imageVersion(options.logo),
						});
						return (yield* sha256([design, settings.title, icon, logo].join("\0"))).slice(0, 12);
					}),
				};
			}),
		).pipe(Layer.provide(Digest.layerWebCrypto));
	}
}

/** What a signature covers: the text and the version it was made for. */
const payload = (title: string, badge: string | undefined, version: string) =>
	encoder.encode([title, badge ?? "", version].join("\0"));

const Params = Schema.Struct({
	title: Schema.NonEmptyString,
	badge: Schema.optionalKey(Schema.String),
	v: Schema.String,
	s: Schema.String,
});

export function socialImage(options: SocialImageOptions): SocialImage {
	const path = options.path ?? "/social-image.png";
	const width = options.width ?? 1200;
	const height = options.height ?? 630;
	const { component: Title, box, lineHeight, maxLines = 4, sizes = [48, 96] } = options.title;
	const Card = options.card;

	const layer = Layer.mergeAll(Signer.layer, Design.layer(options)).pipe(
		Layer.provideMerge(Fonts.layer(options.fallbackFonts ?? [])),
		Layer.provideMerge(Assets.layer),
	);
	const runtime = astroRuntime(layer);

	const takumiOptions = Effect.gen(function* () {
		const fonts = yield* Fonts;
		return {
			css: `${fonts.variables}\n${options.css}`,
			fonts: [...(yield* fonts.faces)],
			loadFallbackFonts: fonts.fallback,
			emoji: "from-font" as const,
		};
	});

	/** The largest size in `sizes` whose title fits the box; below the smallest the card clamps it. */
	const titleSize = Effect.fn("SocialImage.titleSize")(function* (title: string) {
		const shared = yield* takumiOptions;
		const [min, max] = sizes;
		const fits = (size: number) =>
			takumi("social image title", () =>
				measure(
					<div style={{ display: "flex", width: box.width }}>
						<Title text={title} size={size} clamp={false} />
					</div>,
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
		const longest = title.split(/\s+/).reduce((a, b) => (b.length > a.length ? b : a), "");
		const { width: word = 0 } = yield* takumi("social image title", () =>
			measure(
				<div style={{ display: "flex", whiteSpace: "nowrap" }}>
					<Title text={longest} size={max} clamp={false} />
				</div>,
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

	const draw = Effect.fn("SocialImage.draw")(function* (title: string, badge: string | undefined) {
		const settings = yield* siteSettings;
		const { icon, logo } = yield* Effect.all({
			icon: imageBytes(options.icon),
			logo: imageBytes(options.logo),
		});
		const images = [
			...Option.toArray(Option.map(icon, (data) => ({ src: "icon", data }))),
			...Option.toArray(Option.map(logo, (data) => ({ src: "logo", data }))),
		];
		const shared = yield* takumiOptions;
		const size = yield* titleSize(title);
		const paint = (drawn: typeof images) =>
			takumi("social image", () =>
				render(
					<Card
						title={title}
						badge={badge}
						siteName={settings.title ?? ""}
						icon={drawn.some((image) => image.src === "icon") ? "icon" : null}
						logo={drawn.some((image) => image.src === "logo") ? "logo" : null}
						titleSize={size}
					/>,
					{ ...shared, width, height, images: drawn },
				),
			);
		// The images are decoration: a damaged upload costs the card its images, not the card.
		const png = yield* paint(images).pipe(
			Effect.catchTag("EmdashKit.RenderFailed", (error) =>
				images.length === 0
					? Effect.fail(error)
					: Effect.logError(
							`social image drawn without its ${images.map((image) => image.src).join(" and ")}, which cannot be drawn: ${causeMessage(error.cause)}`,
						).pipe(Effect.andThen(paint([]))),
			),
		);
		return new Uint8Array(png);
	});

	const app = Effect.gen(function* () {
		const params = yield* HttpServerRequest.schemaSearchParams(Params).pipe(
			Effect.mapError(() => new InvalidUrl()),
		);
		const valid = yield* (yield* Signer).verify(
			payload(params.title, params.badge, params.v),
			params.s,
		);
		if (!valid) return yield* new InvalidUrl();
		// A URL signed for an earlier design or favicon still names a text this site made: a share
		// made before the change, or a page rendered by an isolate whose settings were a moment
		// behind. It leads to the image of the current version instead of breaking.
		const version = yield* (yield* Design).version;
		if (params.v !== version) {
			const current = yield* url({ title: params.title, badge: params.badge });
			if (!current) return yield* new InvalidUrl();
			return HttpServerResponse.redirect(current, {
				status: 302,
				headers: { "cache-control": "no-store" },
			});
		}
		const png = yield* draw(params.title, params.badge);
		return HttpServerResponse.uint8Array(png, {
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
		}),
		edgeCached,
		HttpMiddleware.searchParamsParser,
	);

	const url = Effect.fn("SocialImage.url")(function* ({ title, badge }: SocialImageText) {
		const text = title.trim();
		if (!text) return null;
		const version = yield* (yield* Design).version;
		const signature = yield* (yield* Signer).sign(payload(text, badge || undefined, version));
		const params = new URLSearchParams({
			title: text,
			...(badge ? { badge } : {}),
			v: version,
			s: signature,
		});
		return `${path}?${params}`;
	});

	return {
		GET: runtime.route(app),
		url: (text) =>
			runtime.run(
				url(text).pipe(
					Effect.catchTag("EmdashKit.SocialImageUnavailable", () => Effect.succeed(null)),
				),
			),
		width,
		height,
	};
}
