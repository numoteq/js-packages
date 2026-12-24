import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const stub = (name: string) => fileURLToPath(new URL(`tests/stubs/${name}.ts`, import.meta.url));

// The Workers runtime module and Astro's virtual modules exist only in a site's build.
export default defineConfig({
	resolve: {
		alias: {
			"cloudflare:workers": stub("cloudflare-workers"),
			"astro:assets": stub("astro-assets"),
			"emdash/runtime": stub("emdash-runtime"),
			"virtual:@numoteq/emdash-kit/emdash-image-endpoint": stub("emdash-image-endpoint"),
			"virtual:@numoteq/emdash-kit/site": stub("site"),
		},
	},
	test: {
		// Astro's image service reads `import.meta.env`, which exists only in modules Vite transforms.
		server: { deps: { inline: ["astro"] } },
		setupFiles: [stub("caches")],
	},
});
