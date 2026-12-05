import { defineConfig } from "tsdown";

// Astro's virtual modules and the Workers runtime module resolve in the site's own build.
export default defineConfig({
	entry: {
		"social-image": "src/social-image.tsx",
		favicon: "src/favicon.tsx",
	},
	format: "esm",
	dts: true,
	clean: true,
	outDir: "dist",
	external: [/^astro:/, /^cloudflare:/],
});
