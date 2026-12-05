import { fontData } from "astro:assets";
import { Context, Effect, Layer } from "effect";
import type { FontDetails, FontLoader } from "takumi-js";

import { AssetUnavailable, Assets } from "./platform.js";

/** A font Takumi may fall back to for characters the site's fonts lack, such as emoji. */
export interface FallbackFont {
	/** The family name to register it under. */
	readonly name: string;
	/** Its built URL, e.g. a `?url` import of a WOFF2 file. */
	readonly url: string;
}

/**
 * Every family of the Astro Fonts API (`fonts` in astro.config.mjs) is registered under its CSS
 * variable's name (`--font-sora` as `font-sora`), and the stylesheet given to Takumi points each
 * variable at it. The site's own font utilities then resolve exactly as on its pages, and a font
 * changed in astro.config.mjs reaches every image without touching it.
 */
export class Fonts extends Context.Service<
	Fonts,
	{
		readonly faces: Effect.Effect<ReadonlyArray<FontDetails>, AssetUnavailable>;
		/** `:root` declarations of the Fonts API variables, to put before the site's CSS. */
		readonly variables: string;
		/** The files behind every face, so a font change makes a new image version. */
		readonly fingerprint: string;
		readonly fallback: (characters: string[]) => FontLoader[] | undefined;
	}
>()("@numoteq/emdash-kit/fonts") {
	static layer(fallbacks: ReadonlyArray<FallbackFont>): Layer.Layer<Fonts, never, Assets> {
		return Layer.effect(
			Fonts,
			Effect.gen(function* () {
				const assets = yield* Assets;
				const families = Object.entries(fontData).map(([variable, faces]) => ({
					variable,
					name: variable.replace(/^--/, ""),
					faces,
				}));
				const files = families.flatMap(({ name, faces }) =>
					faces.flatMap((face) => {
						const url = face.src[0]?.url;
						if (!url) return [];
						return [
							{
								name,
								url,
								// A static face keeps its weight; a variable file covers its range itself.
								weight: /^\d+$/.test(face.weight ?? "") ? Number(face.weight) : undefined,
								style: face.style === "italic" ? "italic" : undefined,
							},
						];
					}),
				);
				const faces = Effect.forEach(
					files,
					({ url, weight, style, name }) =>
						assets.read(url).pipe(
							Effect.map((data): FontDetails => ({
								name,
								data,
								...(weight === undefined ? {} : { weight }),
								...(style === undefined ? {} : { style }),
							})),
						),
					{ concurrency: "unbounded" },
				);
				return {
					faces,
					variables: `:root { ${families.map(({ variable, name }) => `${variable}: "${name}";`).join(" ")} }`,
					fingerprint: files.map(({ url }) => url).join("\n"),
					fallback: () =>
						fallbacks.length === 0
							? undefined
							: fallbacks.map(({ name, url }) => ({
									name,
									data: () => Effect.runPromise(assets.read(url)),
								})),
				};
			}),
		);
	}
}
