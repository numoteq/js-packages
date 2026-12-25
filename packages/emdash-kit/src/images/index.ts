import type { AstroIntegration } from "astro";

import { siteModule } from "../internal/site-module.js";

const EMDASH_ENDPOINT = "@emdash-cms/cloudflare/image-endpoint";
const VIRTUAL_ID = "virtual:@numoteq/emdash-kit/emdash-image-endpoint";

/**
 * Limits the sizes the site's images exist in, on its pages and at the image endpoint, so that
 * nobody can make Cloudflare bill others, and converts uploaded HEIC and TIFF photos to JPEG. Goes
 * after `emdash()`, whose endpoint it wraps and whose authentication the conversion relies on.
 */
export function images(): AstroIntegration {
	return {
		name: "@numoteq/emdash-kit/images",
		hooks: {
			"astro:config:setup": ({ config, addMiddleware, updateConfig }) => {
				const { endpoint, service } = config.image;
				if (endpoint.entrypoint !== EMDASH_ENDPOINT || !("runtime" in service)) {
					throw new Error(
						"images() goes after emdash() in `integrations` and needs the Cloudflare adapter's default `imageService`",
					);
				}
				updateConfig({
					image: {
						service: { runtime: { entrypoint: "@numoteq/emdash-kit/images/service" } },
						endpoint: { entrypoint: "@numoteq/emdash-kit/images/endpoint" },
					},
					vite: {
						plugins: [
							siteModule(VIRTUAL_ID, `export { GET } from ${JSON.stringify(EMDASH_ENDPOINT)};`),
						],
					},
				});
				addMiddleware({ entrypoint: "@numoteq/emdash-kit/images/middleware", order: "pre" });
			},
		},
	};
}
