/**
 * Browser-visible paths, derived from the site host so the page and the Worker agree without any
 * shared configuration. Dependency-free: `@numoteq/analytics-kit/client` ships this file alone.
 */

/**
 * The internal sGTM prefix, also the web container's `server_container_url`. The browser never
 * sends it as it is: the shim encodes every request under it into a token, and the Worker decodes
 * the token back into the sGTM path.
 */
export const SGTM_PREFIX = "/_sgtm";

/**
 * The internal Google tag gateway prefix. The loader takes the container from Google's gateway
 * under this path, so the container is in gateway mode and builds every Google endpoint it supports
 * (Ads conversions, `ccm/collect`, remarketing, …) as a path under it instead of a Google host.
 * The shim encodes those requests like the sGTM ones, and the Worker forwards them to the gateway.
 */
export const GATEWAY_PREFIX = "/_gtg";

/** The only sGTM path a browser may reach: where the Google tag sends to its `server_container_url`. */
const SGTM_COLLECT_PATH = "/g/collect";

/** Mixed into the hash. Changing it moves every site to new paths. */
const LABEL = "analytics/1";

/** FNV-1a, 32 bits. Only has to look random per site, not resist an attacker. */
function fnv1a(input: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < input.length; index += 1) {
		hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193);
	}
	return hash >>> 0;
}

function pathHash(host: string): string {
	return fnv1a(`${LABEL}\n${host.toLowerCase()}`).toString(36);
}

/** The `<script src>` that loads the container, e.g. `loaderPath(location.host)`. */
export function loaderPath(host: string): string {
	return `/${pathHash(host)}.js`;
}

/** `/<hash>/`: prefix of an encoded browser request. */
export function encodedPrefix(host: string): string {
	return `/${pathHash(host)}/`;
}

/**
 * The sGTM path of a decoded token: `/_sgtm/g/collect?v=2` becomes `/g/collect?v=2`. Anything but
 * {@link SGTM_COLLECT_PATH} under the prefix is `null`: the Data Client's path takes events the
 * server vouches for, so a visitor must not reach it.
 */
export function sgtmPathOf(target: string): string | null {
	const collect = SGTM_PREFIX + SGTM_COLLECT_PATH;
	return target.split("?", 1)[0] === collect ? target.slice(SGTM_PREFIX.length) : null;
}

/**
 * The gateway path of a decoded token, prefix included, because the gateway answers under the path
 * the container was served from: `/_gtg/gs/ccm/collect?…` stays as it is. Anything outside the
 * prefix, the bare prefix, or a remainder starting with `//` is `null`.
 */
export function gatewayPathOf(target: string): string | null {
	if (!target.startsWith(`${GATEWAY_PREFIX}/`) || target.startsWith(`${GATEWAY_PREFIX}//`)) {
		return null;
	}
	return target;
}

/** The gateway host of a web container: `GTM-ABC123` is served by `gtm-abc123.fps.goog`. */
export function gatewayHost(gtmId: string): string {
	return `${gtmId.toLowerCase()}.fps.goog`;
}
