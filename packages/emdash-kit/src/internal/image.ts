import type { MediaValue } from "emdash";
import { Effect, Option } from "effect";

import { MediaStorage, type MediaUnavailable } from "./platform.js";

/**
 * An image a social image may show, with a version that changes when the image does.
 * `@numoteq/emdash-kit/favicon` provides the admin's favicon as one; `mediaImage` makes one of an
 * image field.
 */
export interface ImageSource {
	readonly version: Effect.Effect<Option.Option<string>>;
	readonly bytes: Effect.Effect<Option.Option<Uint8Array>, MediaUnavailable, MediaStorage>;
}

/** An optional image's version, "" without one. */
export const imageVersion = (image: ImageSource | undefined): Effect.Effect<string> =>
	image ? image.version.pipe(Effect.map(Option.getOrElse(() => ""))) : Effect.succeed("");

/** An optional image's bytes. */
export const imageBytes = (image: ImageSource | undefined) =>
	image ? image.bytes : Effect.succeedNone;

const INTERNAL_MEDIA_PREFIX = "/_emdash/api/media/file/";

/** Where EmDash's storage keeps a media value's file; none for another provider's media. */
const storageKeyOf = (value: MediaValue): string | undefined => {
	const key = value.meta?.storageKey;
	if (typeof key === "string" && key) return key;
	const src = value.src?.split("?")[0];
	return src?.startsWith(INTERNAL_MEDIA_PREFIX)
		? src.slice(INTERNAL_MEDIA_PREFIX.length)
		: undefined;
};

/**
 * The image of an image field, such as a logo in a site-wide entry. `load` runs on every page and
 * every image request, so it should be a read EmDash caches for the request. The media ID is the
 * version: a new upload is a new ID, while "Replace" in the media library keeps it.
 */
export function mediaImage(load: () => Promise<MediaValue | null | undefined>): ImageSource {
	const file = Effect.promise(load).pipe(
		Effect.map((value) => {
			const key = value ? storageKeyOf(value) : undefined;
			return value && key ? Option.some({ key, version: value.id }) : Option.none();
		}),
	);
	return {
		version: file.pipe(Effect.map(Option.map(({ version }) => version))),
		bytes: file.pipe(
			Effect.flatMap(
				Option.match({
					onNone: () => Effect.succeedNone,
					onSome: ({ key }) =>
						Effect.flatMap(MediaStorage, (storage) => storage.read(key)).pipe(
							Effect.map(Option.some),
						),
				}),
			),
		),
	};
}
