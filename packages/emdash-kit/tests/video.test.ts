import { afterEach, describe, expect, it, vi } from "vitest";

import { videoPlayer, youtubeThumbnail } from "../src/video.js";

const thumbnail = (id: string) =>
	youtubeThumbnail({ params: { id } } as never) as Promise<Response>;

const youtube = (pictures: string[]) => {
	const fetch = vi.fn<(url: string) => Promise<Response>>(async (url) =>
		pictures.some((picture) => url.endsWith(`/${picture}.jpg`))
			? new Response(url)
			: new Response("grey placeholder", { status: 404 }),
	);
	vi.stubGlobal("fetch", fetch);
	return fetch;
};

afterEach(() => vi.unstubAllGlobals());

describe("videoPlayer", () => {
	it("moves a YouTube player to the host without cookies", () => {
		expect(videoPlayer("https://www.youtube.com/embed/dQw4w9WgXcQ?start=30")).toEqual({
			provider: "YouTube",
			src: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=30&autoplay=1",
			thumbnail: "/video-thumbnail/dQw4w9WgXcQ.jpg",
		});
	});

	it("gives a playlist no thumbnail", () => {
		const player = videoPlayer("https://www.youtube.com/embed/videoseries?list=PL1");
		expect(player?.provider).toBe("YouTube");
		expect(player?.thumbnail).toBeUndefined();
	});

	it("asks a Vimeo player not to track", () => {
		expect(videoPlayer("https://player.vimeo.com/video/76979871")).toEqual({
			provider: "Vimeo",
			src: "https://player.vimeo.com/video/76979871?autoplay=1&dnt=1",
		});
	});

	it("takes no other page for a player", () => {
		for (const address of ["https://www.youtube.com/", "https://example.com/embed/x", "", "x"]) {
			expect(videoPlayer(address)).toBeNull();
		}
	});
});

describe("youtubeThumbnail", () => {
	it("serves the large picture, and the small one of a video without it", async () => {
		youtube(["maxresdefault", "hqdefault"]);
		expect(await (await thumbnail("dQw4w9WgXcQ")).text()).toContain("maxresdefault");
		youtube(["hqdefault"]);
		expect(await (await thumbnail("jNQXAC9IVRw")).text()).toContain("hqdefault");
	});

	it("answers 404 to an unknown video and asks YouTube only for a video ID", async () => {
		const fetch = youtube([]);
		expect((await thumbnail("aaaaaaaaaaa")).status).toBe(404);
		fetch.mockClear();
		expect((await thumbnail("../x")).status).toBe(404);
		expect(fetch).not.toHaveBeenCalled();
	});
});
