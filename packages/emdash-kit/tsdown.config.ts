import { defineConfig } from "tsdown";

// Astro's virtual modules and the Workers runtime module resolve in the site's own build.
export default defineConfig({
	entry: {
		"social-image": "src/social-image.tsx",
		favicon: "src/favicon.tsx",
		"file-block/index": "src/file-block/index.ts",
		"file-block/plugin": "src/file-block/plugin.ts",
		"images/index": "src/images/index.ts",
		"images/service": "src/images/service.ts",
		"images/endpoint": "src/images/endpoint.ts",
		"page-check/index": "src/page-check/index.ts",
		"page-check/plugin": "src/page-check/plugin.ts",
		"page-check/middleware": "src/page-check/middleware.ts",
		video: "src/video.ts",
	},
	format: "esm",
	dts: true,
	clean: true,
	outDir: "dist",
	external: [/^astro:/, /^cloudflare:/, /^virtual:/],
});
