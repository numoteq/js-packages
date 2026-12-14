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
 * The sGTM path of a decoded token: `/_sgtm/g/collect?v=2` becomes `/g/collect?v=2`. A path
 * outside the prefix, the bare prefix, or one whose remainder starts with `//` (a
 * protocol-relative URL that would leave sGTM) is `null`.
 */
export function sgtmPathOf(target: string): string | null {
	if (!target.startsWith(`${SGTM_PREFIX}/`) || target.startsWith(`${SGTM_PREFIX}//`)) return null;
	return target.slice(SGTM_PREFIX.length);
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

/**
 * The internal prefix for Google measurement hosts the gateway does not route: a served script's
 * `https://pagead2.googlesyndication.com/ccm/collect` becomes `<site>/_gext/pagead2.googlesyndication.com/ccm/collect`,
 * and the Worker forwards it to the host named in the path, only when the host and path are on
 * {@link GOOGLE_HOSTS}.
 */
export const EXTERNAL_PREFIX = "/_gext";

/**
 * Google's measurement hosts, as Google's own scripts name them, each with the paths the proxy may
 * forward to it (`[]`: any path). The list is the allowlist of the forward too, so the Worker can
 * never be used to reach anything else. `www.google.com` serves far more than measurement, so only
 * its measurement paths pass.
 */
export const GOOGLE_HOSTS: Readonly<Record<string, readonly string[]>> = {
	"www.google.com": [
		"/ccm/",
		"/pagead/",
		"/rmkt/",
		"/measurement/",
		"/gmp/",
		"/travel/flights/click/conversion",
	],
	"www.googleadservices.com": [],
	"pagead2.googlesyndication.com": [],
	"connect.pagead2.googlesyndication.com": [],
	"ade.googlesyndication.com": [],
	"adservice.google.com": [],
	"ad.doubleclick.net": [],
	"googleads.g.doubleclick.net": [],
	"stats.g.doubleclick.net": [],
};

/**
 * The Google URL a decoded `/_gext/<host>/<path>` token stands for, or `null` when the host or
 * the path is not on {@link GOOGLE_HOSTS}.
 */
export function externalUrlOf(target: string): URL | null {
	if (!target.startsWith(`${EXTERNAL_PREFIX}/`)) return null;
	const rest = target.slice(EXTERNAL_PREFIX.length + 1);
	const slash = rest.indexOf("/");
	const host = slash === -1 ? rest : rest.slice(0, slash);
	const path = slash === -1 ? "/" : rest.slice(slash);
	const paths = Object.hasOwn(GOOGLE_HOSTS, host) ? GOOGLE_HOSTS[host] : undefined;
	if (paths === undefined || path.startsWith("//")) return null;
	if (paths.length > 0 && !paths.some((allowed) => path.startsWith(allowed))) return null;
	const url = new URL(`https://${host}${path}`);
	return url.host === host ? url : null;
}

/** The gateway host of a web container: `GTM-ABC123` is served by `gtm-abc123.fps.goog`. */
export function gatewayHost(gtmId: string): string {
	return `${gtmId.toLowerCase()}.fps.goog`;
}
