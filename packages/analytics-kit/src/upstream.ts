/** Anything with a Workers `fetch`: a Workers VPC binding or a service binding. */
export interface UpstreamBinding {
	fetch(request: Request): Promise<Response>;
}

/** A binding, or a base URL such as `https://sgtm.example.com`. */
export type UpstreamInput = UpstreamBinding | string;

/** What one request needs: the binding itself, or the parsed base URL. */
export type UpstreamTarget = UpstreamBinding | URL;

/** A VPC binding routes by its own configuration, so the host of the URL is a placeholder. */
const PLACEHOLDER = "http://analytics.internal";

export function toTarget(upstream: UpstreamInput): UpstreamTarget {
	return typeof upstream === "string" ? new URL(upstream) : upstream;
}

/** One request to an upstream. A base URL replaces its own path with `path`, as a proxy would. */
export function callUpstream(
	target: UpstreamTarget,
	path: string,
	init: RequestInit,
): Promise<Response> {
	if (!path.startsWith("/") || path.startsWith("//")) {
		throw new Error(`refusing a non-canonical upstream path: ${path}`);
	}
	return target instanceof URL
		? fetch(new URL(path, target), init)
		: target.fetch(new Request(`${PLACEHOLDER}${path}`, init));
}

/**
 * One request to a Google host (the tag gateway or an allowlisted `/_gext` host). Without
 * `target`, goes directly to `https://<host><path>`. With a base URL, goes to
 * `<base>/<host><path>` (preserving any path prefix on `<base>`). With a binding, goes to
 * `http://analytics.internal/<host><path>`.
 */
export function callGateway(
	target: UpstreamTarget | undefined,
	host: string,
	path: string,
	init: RequestInit,
): Promise<Response> {
	if (!path.startsWith("/") || path.startsWith("//")) {
		throw new Error(`refusing a non-canonical gateway path: ${path}`);
	}
	if (target === undefined) {
		return fetch(`https://${host}${path}`, init);
	}
	if (target instanceof URL) {
		const basePath = target.pathname.endsWith("/") ? target.pathname.slice(0, -1) : target.pathname;
		return fetch(new URL(`${basePath}/${host}${path}`, target.origin), init);
	}
	return target.fetch(new Request(`${PLACEHOLDER}/${host}${path}`, init));
}
