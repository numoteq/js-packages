import type { LocalImageService } from "astro";
import { baseService } from "astro/assets";
import { isESMImportedImage } from "astro/assets/utils";

import { servedWidth } from "./widths.js";

/**
 * The Cloudflare adapter's runtime image service, Astro's base service with a `transform` that
 * leaves the work to the endpoint, printing only the widths the endpoint serves.
 */
const service: LocalImageService = {
	...baseService,
	transform: async (data, { format }) => ({ data, format }),

	/** One candidate per file, its `w` descriptor the width of that file. */
	async getSrcSet(options, imageConfig, logger) {
		const candidates = (await baseService.getSrcSet?.(options, imageConfig, logger)) ?? [];
		// Known for imported images only; the others are not enlarged either, but Astro cannot tell.
		const originalWidth = isESMImportedImage(options.src) ? options.src.width : Infinity;
		const seen = new Set<number>();
		return candidates.flatMap(({ transform, descriptor, ...rest }) => {
			if (!transform.width) return [{ ...rest, transform, descriptor }];
			const width = Math.min(servedWidth(transform.width), originalWidth);
			if (seen.has(width)) return [];
			seen.add(width);
			const height = transform.height && Math.round((transform.height * width) / transform.width);
			return [
				{
					...rest,
					transform: { ...transform, width, height },
					descriptor: descriptor?.endsWith("w") ? `${width}w` : descriptor,
				},
			];
		});
	},

	/** Without a height, `fit` or `position`: the endpoint serves the whole image and CSS crops it. */
	getURL: ({ src, width, quality, format }, imageConfig, logger) =>
		baseService.getURL(
			{ src, width: width && servedWidth(width), quality, format },
			imageConfig,
			logger,
		),
};

export default service;
