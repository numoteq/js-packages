import { Context, Layer, Result } from "effect";

import type { CookieScope } from "./cookies.js";
import {
	CookieScopeOption,
	decodePart,
	GoogleUpstream,
	GtmId,
	optionalPart,
	Upstream,
} from "./schema.js";
import { toTarget, type UpstreamInput, type UpstreamTarget } from "./upstream.js";

export type { UpstreamBinding, UpstreamInput } from "./upstream.js";

/**
 * What a site passes in, usually straight from its Worker env. Every part is optional and turns
 * only itself off when missing, so previews and local development stay quiet.
 */
export interface AnalyticsOptions {
	/** Id of the web container (`GTM-…`) whose `gtm.js` is loaded, not of the server container. */
	readonly gtmId?: string | undefined;
	/** Server-side GTM: a Workers VPC or service binding, or a base URL. */
	readonly sgtm?: UpstreamInput | undefined;
	/**
	 * Base URL (or binding) that replaces Google's tag gateway; for tests and labs. Requests go to
	 * `<base>/<gateway host><path>`. When omitted, requests go to `https://<gateway host><path>`.
	 */
	readonly google?: UpstreamInput | undefined;
	/**
	 * Only for a site on a subdomain of a domain it shares with other sites (`pine.plzen.eu`): where
	 * its own cookies live, so the cookie cleanup never deletes a cookie of a neighbour.
	 */
	readonly cookieScope?: CookieScope | undefined;
}

export interface ResolvedOptions {
	readonly gtmId: string | undefined;
	readonly sgtm: UpstreamTarget | undefined;
	readonly google: UpstreamTarget | undefined;
	/** True when `google` was provided but invalid, so requests fail closed instead of hitting Google. */
	readonly googleInvalid: boolean;
	readonly cookieScope: CookieScope | undefined;
	/** Why a part is off, in plain language; logged once when the proxy is created. */
	readonly warnings: readonly string[];
}

export class ProxyConfig extends Context.Service<ProxyConfig, ResolvedOptions>()(
	"@numoteq/analytics-kit-kit/proxy-config",
) {
	static layer(options: ResolvedOptions): Layer.Layer<ProxyConfig> {
		return Layer.succeed(ProxyConfig, options);
	}
}

/**
 * Validates each part on its own: a missing or invalid `gtmId` empties the loader alone, while
 * without `sgtm` both the loader and the prefix are off. An invalid `google` override warns and
 * fails closed with 502 instead of falling back to real Google, and an invalid `cookieScope` leaves
 * the cookies of every domain alone, host-only ones aside.
 */
export function resolveOptions(options: AnalyticsOptions): ResolvedOptions {
	const gtmId = decodePart(GtmId, options.gtmId, "gtmId", "the loader serves an empty script");
	const sgtm = decodePart(
		Upstream,
		options.sgtm,
		"sgtm",
		"the loader serves an empty script and /_sgtm answers 404",
	);
	const google = optionalPart(
		GoogleUpstream,
		options.google,
		"google",
		"gateway requests fail with 502",
	);
	const cookieScope = optionalPart(
		CookieScopeOption,
		options.cookieScope,
		"cookieScope",
		"only host-only cookies are expired",
	);

	return {
		gtmId: Result.isSuccess(gtmId) ? gtmId.success : undefined,
		sgtm: Result.isSuccess(sgtm) ? toTarget(sgtm.success) : undefined,
		google:
			Result.isSuccess(google) && google.success !== undefined
				? toTarget(google.success)
				: undefined,
		googleInvalid: Result.isFailure(google),
		cookieScope: Result.isSuccess(cookieScope) ? cookieScope.success : {},
		warnings: [
			...[gtmId, sgtm, google].flatMap((part) => (Result.isFailure(part) ? [part.failure] : [])),
			...(Result.isFailure(cookieScope) ? [cookieScope.failure] : []),
		],
	};
}
