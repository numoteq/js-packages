import type { MediaReference, MediaValue } from "emdash";

/** An image field's value, or a media setting such as the favicon (Settings > General). */
export type Media = MediaValue | MediaReference;

/**
 * Where EmDash's storage keeps a media file: an image field's `meta.storageKey`, else the last
 * segment of its URL, which holds for EmDash's own media route and for a public bucket URL. None
 * for another provider's media, which EmDash does not store.
 */
export const storageKey = (value: Media | null | undefined): string | undefined => {
	if (!value) return undefined;
	if ("mediaId" in value) return lastSegment(value.url);
	if (value.provider && value.provider !== "local") return undefined;
	const meta = value.meta?.storageKey;
	return typeof meta === "string" && meta ? meta : lastSegment(value.src);
};

const lastSegment = (url: string | undefined) => url?.split("?")[0]?.split("/").pop() || undefined;
