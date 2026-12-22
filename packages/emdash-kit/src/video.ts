import type { APIRoute } from "astro";

export interface VideoPlayer {
	provider: "YouTube" | "Vimeo";
	/** The player's address, set to play at once: load it when the visitor asks for the video. */
	src: string;
	/** The video's picture on this site; Vimeo has none without asking its API. */
	thumbnail?: string;
}

const YOUTUBE_HOSTS = new Set(["www.youtube.com", "www.youtube-nocookie.com"]);
const YOUTUBE_ID = /^[\w-]{11}$/;

/** The YouTube or Vimeo player at an address EmDash's `iframe` block stores, else `null`. */
export function videoPlayer(address: string): VideoPlayer | null {
	if (!URL.canParse(address)) return null;
	const url = new URL(address);
	url.searchParams.set("autoplay", "1");
	const [, embed, id = ""] = url.pathname.split("/");
	if (YOUTUBE_HOSTS.has(url.host) && embed === "embed") {
		// YouTube's own host for players that set no cookies.
		url.host = "www.youtube-nocookie.com";
		// `/embed/videoseries` plays a playlist, which has no picture of its own.
		const thumbnail =
			YOUTUBE_ID.test(id) && id !== "videoseries" ? `/video-thumbnail/${id}.jpg` : undefined;
		return { provider: "YouTube", src: url.href, thumbnail };
	}
	if (url.host === "player.vimeo.com") {
		url.searchParams.set("dnt", "1");
		return { provider: "Vimeo", src: url.href };
	}
	return null;
}

/**
 * The route `/video-thumbnail/[id].jpg`: the picture of a YouTube video, served from the site
 * itself, so a visitor's browser asks YouTube for nothing before the video is played.
 */
export const youtubeThumbnail: APIRoute = async ({ params: { id = "" } }) => {
	const notFound = new Response(null, { status: 404 });
	if (!YOUTUBE_ID.test(id)) return notFound;
	const picture = (name: string) => fetch(`https://i.ytimg.com/vi/${id}/${name}.jpg`);
	// Older videos have no large picture; the small one exists for every video.
	const large = await picture("maxresdefault");
	const { ok, body } = large.ok ? large : await picture("hqdefault");
	if (!ok) return notFound;
	return new Response(body, {
		headers: { "content-type": "image/jpeg", "cache-control": "public, max-age=604800" },
	});
};
