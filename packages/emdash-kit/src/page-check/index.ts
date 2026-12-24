import type { AstroIntegration } from "astro";
import type { PluginDescriptor } from "emdash";

import pkg from "../../package.json" with { type: "json" };
import { siteModule } from "../internal/site-module.js";

const NAME = "@numoteq/emdash-kit/page-check";
export const PLUGIN = { id: "page-check", version: pkg.version };

/**
 * Two read-only MCP tools for agents that edit the site: what its rich text can hold, and what a
 * draft shows on its page. For the `plugins` of `emdash()`; needs `pageCheckRenderer()` too.
 */
export function pageCheck(): PluginDescriptor {
	return {
		...PLUGIN,
		format: "native",
		entrypoint: `${NAME}/plugin`,
	};
}

/**
 * Lets `pageCheck()` render the site's own pages with a draft in them. Goes after `emdash()` in
 * `integrations`, whose request context it builds on.
 */
export function pageCheckRenderer(): AstroIntegration {
	return {
		name: NAME,
		hooks: {
			"astro:config:setup": ({ config, addMiddleware, updateConfig }) => {
				const names = config.integrations.map(({ name }) => name);
				const emdash = names.indexOf("emdash");
				if (emdash === -1 || names.indexOf(NAME) < emdash) {
					throw new Error("pageCheckRenderer() goes after emdash() in `integrations`");
				}
				updateConfig({
					vite: {
						plugins: [
							siteModule(
								"virtual:@numoteq/emdash-kit/site",
								'export { default } from "@astrojs/cloudflare/entrypoints/server";',
							),
						],
					},
				});
				addMiddleware({
					entrypoint: `${NAME}/middleware`,
					order: "pre",
				});
			},
		},
	};
}
