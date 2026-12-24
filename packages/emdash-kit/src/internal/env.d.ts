// The Workers runtime, as far as this package uses it. The site's build resolves the module.
declare module "cloudflare:workers" {
	export const env: Record<string, unknown>;
	export function waitUntil(promise: Promise<unknown>): void;
}

interface CacheStorage {
	readonly default: Cache;
}

// EmDash's image endpoint, re-exported in the site's build by the `images()` integration.
declare module "virtual:@numoteq/emdash-kit/emdash-image-endpoint" {
	export const GET: import("astro").APIRoute;
}

// The site's own request handler, re-exported in its build by `pageCheckRenderer()`.
declare module "virtual:@numoteq/emdash-kit/site" {
	const site: {
		fetch(request: Request, env: unknown, context: unknown): Promise<Response>;
	};
	export default site;
}
