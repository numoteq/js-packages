import type { AstroIntegration } from "astro";

const EMDASH_ENDPOINT = "@emdash-cms/cloudflare/image-endpoint";
const VIRTUAL_ID = "virtual:@numoteq/emdash-kit/emdash-image-endpoint";

/**
 * Limits the sizes the site's images exist in, on its pages and at the image endpoint, so that
 * nobody can make Cloudflare bill others. Goes after `emdash()`, whose endpoint it wraps.
 */
export function images(): AstroIntegration {
	return {
		name: "@numoteq/emdash-kit/images",
		hooks: {
			"astro:config:setup": ({ config, updateConfig }) => {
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
							{
								name: "@numoteq/emdash-kit/images",
								// Resolved from the site, which has @emdash-cms/cloudflare; the kit does not.
								resolveId: (id) => (id === VIRTUAL_ID ? `\0${VIRTUAL_ID}` : undefined),
								load: (id) =>
									id === `\0${VIRTUAL_ID}`
										? `export { GET } from ${JSON.stringify(EMDASH_ENDPOINT)};`
										: undefined,
							},
						],
					},
				});
			},
		},
	};
}
