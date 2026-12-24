import type { AstroUserConfig } from "astro";

type VitePlugin = NonNullable<NonNullable<AstroUserConfig["vite"]>["plugins"]>[number];

/** A module resolved from the site, for what the site has installed and the kit does not. */
export function siteModule(id: string, code: string): VitePlugin {
	return {
		name: id,
		resolveId: (requested: string) => (requested === id ? `\0${id}` : undefined),
		load: (requested: string) => (requested === `\0${id}` ? code : undefined),
	};
}
