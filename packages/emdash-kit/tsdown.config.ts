import { defineConfig } from "tsdown";

// Astro's virtual modules and the Workers runtime module resolve in the site's own build.
export default defineConfig({
	entry: {
		"entry-retention/index": "src/entry-retention/index.ts",
		"entry-retention/plugin": "src/entry-retention/plugin.ts",
		"social-image": "src/social-image.tsx",
		favicon: "src/favicon.tsx",
		"file-block/index": "src/file-block/index.ts",
		"file-block/plugin": "src/file-block/plugin.ts",
		"images/index": "src/images/index.ts",
		"images/service": "src/images/service.ts",
		"images/endpoint": "src/images/endpoint.ts",
		"images/middleware": "src/images/middleware.ts",
		"newsletter-consents": "src/newsletter-consents.ts",
		"page-check/index": "src/page-check/index.ts",
		"page-check/plugin": "src/page-check/plugin.ts",
		"page-check/middleware": "src/page-check/middleware.ts",
		video: "src/video.ts",
		"visitor-choices/index": "src/visitor-choices/index.ts",
		"visitor-choices/client": "src/visitor-choices/client.ts",
		"visitor-choices/plugin": "src/visitor-choices/plugin.ts",
		"visitor-choices/text": "src/visitor-choices/text.ts",
	},
	format: "esm",
	dts: true,
	clean: true,
	outDir: "dist",
	external: [/^astro:/, /^cloudflare:/, /^virtual:/],
});
