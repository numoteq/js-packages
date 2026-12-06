import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const stub = (name: string) => fileURLToPath(new URL(`tests/stubs/${name}.ts`, import.meta.url));

// The Workers runtime module and Astro's virtual modules exist only in a site's build.
export default defineConfig({
	resolve: {
		alias: {
			"cloudflare:workers": stub("cloudflare-workers"),
			"astro:assets": stub("astro-assets"),
		},
	},
	test: {
		setupFiles: [stub("caches")],
	},
});
