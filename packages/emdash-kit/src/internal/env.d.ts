// The Workers runtime, as far as this package uses it. The site's build resolves the module.
declare module "cloudflare:workers" {
	export const env: Record<string, unknown>;
	export function waitUntil(promise: Promise<unknown>): void;
}

interface CacheStorage {
	readonly default: Cache;
}
