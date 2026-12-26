# `@numoteq/analytics-kit`

First-party analytics plumbing for sites on Cloudflare Workers and Astro. One package, four parts:

- **A proxy** to self-hosted server-side Google Tag Manager (sGTM), reachable from the page without ad-blocker-shaped URLs.
- **Server events** that send from an API route or an action through the Stape Data Client of our sGTM, with the visitor's identifiers, address and consent.
- **The c15t container script** that loads through the proxy, and the cookies a withdrawn consent deletes in the browser.
- **Client paths** with no dependencies, for the page.

Built on [Effect](https://effect.website) v4. The core is configured at runtime, so one build serves production, previews and local development.

```sh
pnpm add @numoteq/analytics-kit effect
# Astro sites also: astro (7.4.7 or later) and @astrojs/cloudflare (13 or later)
# c15t sites also: c15t @c15t/integrations
```

## Proxy

Ad blockers do not only block `www.googletagmanager.com`. EasyPrivacy and the AdGuard filters also match the URL shapes of a first-party proxy (`/gtm.js`, `?id=GTM-`, `/gtag/js?`, `?v=2&tid=G-`), so a plain reverse proxy on your own domain gets filtered anyway. The proxy avoids every such shape:

1. **Hashed paths.** The container loads from `/<hash>.js` and requests go to `/<hash>/<token>`. The hash derives from the site host, so the page and the Worker agree without configuration and no two sites share a path.
2. **Gateway mode.** The container comes from [Google tag gateway for advertisers](https://developers.google.com/tag-platform/tag-manager/gateway/setup-guide) (`gtm-<id>.fps.goog`) under `/_gtg`. In gateway mode Google's own code builds every endpoint the gateway supports (Ads conversions, `ccm/collect`, remarketing, …) as a path under `<site>/_gtg` instead of a Google host, whatever the container or the Google tag is set up to send, including destinations someone links to the Google tag outside GTM.
3. **Rewritten hosts.** In every script the proxy serves, `www.googletagmanager.com` becomes `<site>/_gtg`, so dependencies such as `gtag/js` and the gateway health check load first-party too. Every other host stays as it is (see [What the proxy refuses](#what-the-proxy-refuses)).
4. **A shim** in front of the container encodes every request under `/_sgtm` and `/_gtg` into a random-looking token: a new one for every hit, always the same one for a script, so the browser caches it. It hooks only what gtm.js and gtag.js send with: `fetch`, `navigator.sendBeacon` and the `src` of script and image elements.
5. **The Worker** decodes tokens back into the path and forwards `/_sgtm` to sGTM, without the prefix, and `/_gtg` to the container's gateway host, with it.

The shim never loads GTM's service worker iframe, so gtag sends every hit from the page, without a failed request.

The `sgtm` upstream (`SGTM_UPSTREAM`) carries what the Google tag sends to its `server_container_url`: `/g/collect` and the server events. The gateway carries the container, its scripts and the Google endpoints it routes. Without `sgtm` the loader serves an empty script and both prefixes answer `404`; without `gtmId` the loader is empty and `/_gtg` answers `404`.

### What the proxy refuses

Whatever an upstream answers is served from the site's own origin, where a script could act as a signed-in editor. So the proxy reaches exactly two upstreams, and neither can put a page there:

- **No other host.** The Ads requests the gateway does not route (`googleads.g.doubleclick.net`, `www.googleadservices.com`, `www.google.com/ccm/collect`, …) go from the browser straight to Google. They need ad consent, rely on Google's own cookies, and Google reads the visitor's location from the connection; the main conversion ping also has a copy on the gateway. They also serve content that is not measurement, so never forward to them from the site.
- **sGTM only at `/g/collect`,** the path the Google tag sends to. The Data Client's path takes events the server vouches for, so from a browser it answers `400`.
- **No page.** A request that opens a document or a frame (`Sec-Fetch-Mode`, `Sec-Fetch-Dest`) answers `400`, and an HTML, XML, SVG or PDF answer is passed on without its body. The gateway's paths cannot be listed, because Google encodes some of them itself.

### Astro

```js
// astro.config.mjs
import { analytics } from "@numoteq/analytics-kit/astro";

export default defineConfig({
	integrations: [analytics() /* , emdash(), c15t(), … */],
});
```

The integration adds middleware that runs before every other middleware and sets `locals.analytics` (see [Server events](#server-events)). It reads the Worker env at runtime:

```ts
// cloudflare.config.ts
import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		// name, entrypoint, compatibilityDate, …
		env: {
			GTM_ID: bindings.text("GTM-XXXXXXX"),
			SGTM_UPSTREAM: bindings.vpcService({ id: "<id>" }),
		},
	},
});
```

- `GTM_ID` is the id of the **web** container whose `gtm.js` is loaded, not of the server container. sGTM knows its own container from its deployment.
- `SGTM_UPSTREAM` reaches sGTM: a Workers VPC binding keeps it off the public internet; a service binding works too, and so does a plain origin such as `https://sgtm.example.com` (no path).
- `ANALYTICS_GOOGLE_UPSTREAM` (optional, for tests and labs): base URL (with an optional path prefix, e.g. `http://localhost:4002/google`) or binding that replaces Google's tag gateway. Leave it unset or empty in production.

Server events are on whenever `SGTM_UPSTREAM` is set; the middleware sets `locals.analytics` on every request. Other names:

```js
analytics({
	gtmIdVar: "WEB_GTM",
	sgtmBinding: "TAGGING",
	googleVar: "GOOGLE_UPSTREAM",
	serverEvents: { path: "/events" },
});
```

### The loader

Load the container from the path for the current host, for example as the script of a consent manager:

```ts
import { loaderPath } from "@numoteq/analytics-kit/client";

const src = loaderPath(location.host);
```

`@numoteq/analytics-kit/client` has no dependencies. Do not add `integrity` to the script: the loader is assembled per site and has no stable hash.

### Other frameworks

`createProxyHandler(options)` returns `(request: Request, context?) => Promise<Response | null>`; `null` means the request belongs to the site. On Workers pass the `ctx` as `context`: a hit sent as the visitor leaves the page is then finished through `waitUntil`, whatever the compatibility date. Without it the runtime may cancel the hit. Create the handler once per isolate:

```ts
import { createProxyHandler } from "@numoteq/analytics-kit";

const handler = createProxyHandler({
	gtmId: env.GTM_ID,
	sgtm: env.SGTM_UPSTREAM,
	google: env.ANALYTICS_GOOGLE_UPSTREAM, // optional, tests and labs only
});
const response = (await handler(request, ctx)) ?? (await site(request));
```

#### Lab / tests

Pass `google` (a base URL with an optional path prefix, or a Workers binding) to redirect the tag gateway's requests away from Google. Every request goes to `<base>/<gateway host><path>`: with `google: "http://localhost:4002/google"`, the container loads from `http://localhost:4002/google/gtm-lab0000.fps.goog/_gtg/gtm.js?id=GTM-LAB0000`. The Ads requests the gateway does not route leave the browser for Google, so a lab blocks them in the browser. Omit `google` in production so requests go directly to `https://<gateway host><path>`. If `google` is set to an invalid value (not an `http(s)` URL without query/hash and not a binding), the proxy logs a warning once and fails closed with `502` instead of calling Google.

### Behaviour

- **Loader:** fetched from the gateway with up to two retries and a 10 s timeout per attempt, then cached for 5 minutes, in the Workers Cache API and in the browser alike, so a published container reaches everyone within 10 minutes. The Cache API holds it once per country and region, because the gateway writes the visitor's location into the container. Server-side preview requests (`X-Gtm-Server-Preview`) and responses that set cookies bypass the cache; a preview is answered `Cache-Control: no-store` with `Vary: X-Gtm-Server-Preview`, so no edge cache can hand it to a normal visitor.
- **Encoded requests:** forwarded once with a 5 s timeout, also when the visitor has already left the page. A hit is never retried, so it cannot count twice.
- **Consent:** sGTM gets every hit and decides. The gateway is Google itself, so a gateway hit that denies `ad_storage` (`gcs` starting `G10`) is answered `204` and never forwarded.
- **Headers of a hit:** everything the browser sent is forwarded, Cloudflare's `cf-*` included, so sGTM tags can read `cf-ipcountry` and friends. Cookies are narrowed to `_ga*`, `_gid`, `_gcl_*`, `_fbp`, `_fbc`, `FPID`, `FPLC`, `FPAU`, `FPGCL*`, `FPGSID`, `_gtmeec`, `sznaiid`, Heureka's `hg_ocm_id` and `_dm_session_attributes`, plus Seznam's `sid` and `udid` when their values are in Seznam's format (`sid` starts with `id=<digits>`, `udid` is a UUID); a site's own `sid` session cookie never passes. `x-forwarded-for`, `-host` and `-proto` describe the original request (the first is rebuilt from `cf-connecting-ip`, so only on Cloudflare), and `authorization` never leaves the site. Hits to the gateway carry the same headers without `cf-*`, plus the location the gateway documents: `x-forwarded-country`, `x-forwarded-region` and `x-forwarded-geolocation` from `request.cf` (outside Workers only the country, from `cf-ipcountry`). A server that is not behind Cloudflare has to set `cf-connecting-ip` and `cf-ipcountry` on the request itself: without a country the container asks `www.google.com/ccm/geo` from the browser, before any consent.
- **Headers of a script:** the loader, and every gateway request without a `gcs`, carry only `accept`, `accept-language`, `user-agent`, `x-forwarded-country` and `x-forwarded-region`. Google gets no address, cookie, city or page URL with them.
- **Failures:** an upstream that is unreachable or too slow answers `502`, an unknown token or a refused request `400`, a plain data request under a prefix `404`. The site's own error page never shows.
- **Turned off:** a part with missing or invalid options logs why once and turns itself off. The loader then answers an empty script with `Cache-Control: no-store`, so pages in previews and local development load quietly.
- **Logs:** JSON, only for failures and parts turned off; Workers Logs already record every request. An upstream that answers 4xx or 5xx, times out or cannot be reached logs `analytics upstream failed` with `path` (`loader`, `gateway` or `sgtm`), `status` (a number, `timeout` or `unreachable`), `durationMs` and `suppressed`. The same path and status logs at most once a minute per isolate, and `suppressed` counts the lines left out before this one. No line holds visitor data or a URL's query.

### GTM setup

Server container:

- **Container Settings → Server container URL:** `https://<site>/_sgtm`. It does not affect routing: the Worker forwards default paths, which sGTM accepts with or without the URL's path.
- **Clients:** the **GA4** client and the **Data Client** (see [Server events](#server-events)). The container is no longer served by sGTM, so a **Web Container** client is not needed.

Web container:

- The Google tag's `server_container_url` is the same `https://<site>/_sgtm`.
- Remove the standard GTM snippet; the page loads the container from the loader path.

**Tag Assistant and the web container's Preview** need Google's debug scripts (`/debug/…`), which the gateway does not serve, so in a debugged page the browser loads them from `www.googletagmanager.com`. A normal visit never asks for them. Turn off the ad blocker (Brave Shields included) for the site while you debug, and allow that host if the site has a Content Security Policy.

## Server events

Conversions the backend confirms (a lead stored, an order paid) are sent from the Worker, not the browser: they survive ad blockers and closed tabs. The event originates on the server and goes through sGTM, which routes it to GA4, Meta CAPI, Umami and OpenPanel like any other hit.

Server container: add the **Data Client** by Stape (`stape-io/data-client`, a client template, managed for us by `terraform-analytics`) and note its path. Give the sender that path (default `/data`). The client parses the JSON body into the event data, so top-level keys become event data: `event_name`, `page_location`, `client_id`, the event params, `user_data` and the rest. The Worker knows nothing about the destinations: the GA4 measurement id, the Umami website, the Meta pixel and the rest are set in the server container's tags. No `api_secret` either: sGTM forwards to GA4 the way it forwards browser hits, not through Google's Measurement Protocol endpoint.

```ts
// an Astro action or API route, after the lead is stored
await locals.analytics.event(
	"generate_lead",
	// submission_id: the ID of the stored lead
	{ form_id: "contact", submission_id: lead.id },
	// what Meta and Google match a conversion by
	{ user: { email: "jan@example.com", phone: "+420 777 123 456" } },
);
```

`locals.analytics.event(name, params, options)`:

- sends in the background through `waitUntil`, so the response does not wait for it; the returned promise exists so a test can await it,
- reads consent at call time from `Astro.locals.c15t.snapshot.effectivePermissions`, because c15t's middleware runs after ours; without c15t everything counts as denied (`x-ga-gcs=G100`) and you pass consent to `createServerEvents` yourself,
- never throws: a failed event is dropped and logged as `analytics server event dropped`, one line per event, with its `event` name, `status` and `durationMs`.

**The site always sends everything, sGTM decides.** Never hold an event, a param or `user` back because of consent: the event carries the consent, and the tags of the server container are the one place that acts on it. A site can only upgrade to 3.0.0 once its server container has these rules, because the hashed contact and the lead ID now arrive without consent too:

- advertising tags (Google Ads, Meta, Sklik) fire only with `ad_storage`,
- GA4 gets `submission_id` only with `analytics_storage`, and never `user_data` or `meta_ph`,
- tools that run without consent (Umami, OpenPanel) never get `submission_id`, `user_data` or `meta_ph`.

`submission_id` is a plain param to this package. `terraform-analytics` documents who gets it (`profiles/gtm/README.md`, "Leads"). Do not call it `lead_id`, which Meta's tag reads as a lead from Meta's own Lead Ads, or `transaction_id`, which is an order.

The sender adds what the browser would have sent, read from the request:

| Field | Source | Sent with |
| --- | --- | --- |
| `page_location` | the request's `Referer`, or a `pageLocation` you pass | always |
| `ip_override`, `user_agent`, also as `x-forwarded-for` and `user-agent` headers | `cf-connecting-ip` (or `x-forwarded-for`), `user-agent`; without a browser behind the request (a webhook) `Mozilla/5.0 (compatible; numoteq-analytics-kit)`, which Umami does not drop as a bot | always |
| `x-ga-gcs`, also as an `x-ga-gcs` header | `G1` + marketing + measurement, the same signal gtag sends | always |
| `client_id` | `_ga`; a random UUID when there is no cookie or analytics consent | `measurement` |
| `cookie` header: `_ga`, `_ga_*`, `_gid`, `FPID`, `FPLC`, `FPGSID` | the request's cookies | `measurement` |
| `cookie` header: the other forwarded cookies (`_gcl_*`, `_fbp`, `_fbc`, …) | the request's cookies | `marketing` |
| `_fbp` / `_fbc` | the cookies; `_fbc` is rebuilt from `fbclid` when the cookie is not there yet | `marketing` |
| `user_data.sha256_email_address` | `user.email`, trimmed, lowercased and SHA-256 hashed in the Worker | always |
| `user_data.sha256_phone_number` | `user.phone` in E.164 with the `+`, hashed: the form Google and Seznam match | always |
| `meta_ph` | the same phone without the `+`, hashed: the form Meta matches | always |

With everything granted, the hit looks like this (one event per request, JSON):

```json
POST /data
{
	"event_name": "generate_lead",
	"client_id": "123456789.1700000000",
	"page_location": "https://site.example/kontakt",
	"ip_override": "203.0.113.9",
	"user_agent": "Mozilla/5.0 …",
	"x-ga-gcs": "G111",
	"form_id": "contact",
	"submission_id": "01KD8Z3V7Q0M5T9XW2B4C6D8EF",
	"_fbp": "fb.1.1730000000.1",
	"user_data": { "sha256_email_address": "…", "sha256_phone_number": "…" },
	"meta_ph": "…"
}
```

The event params travel as top-level event data too, like the browser container's own hits; the sender drops `session_id`, `client_id`, `user_data`, `meta_ph`, `_fbp`, `_fbc`, `ip_override`, `user_agent` and `x-ga-gcs` from them, so a param can neither forge consent nor send a plain e-mail.

The Worker sends no `session_id`: it would need to know the GA4 property to pick its `_ga_<id>` cookie. The consented cookies go along instead, the same allowlist the proxy forwards, and the server container reads the session from them (for example a Cookie Value variable for `_ga_<id>` and a transformation that sets `ga_session_id` on the event). The plain e-mail and phone never leave the Worker. A phone without a country code (`+` or `00`) is left out, because no vendor could match it: normalize it in the site first.

Consent goes as `x-ga-gcs` (`G1` + ad + analytics, the same signal gtag sends), in the body as event data and in the request header, so both kinds of server tags read it the way they read a browser hit. After you change it, check what the server container sends on in each consent state; with Google's image run locally and its outgoing requests held back, nothing is counted.

Without Effect, `createServerEvents(options)` returns `{ send(request, event, consent) }`; it is the sender alone, so it needs `upstream` again. Without an upstream it logs why once and drops events. With Effect, use the `ServerEvents` service; `./server` exports it with `RequestContext`, `gcsOf` and the typed errors:

```ts
import { Effect } from "effect";
import { RequestContext, ServerEvents } from "@numoteq/analytics-kit/server";

const program = Effect.gen(function* () {
	const events = yield* ServerEvents;
	yield* events.send(RequestContext.fromRequest(request, consent), {
		name: "generate_lead",
		params: { form_id: "contact" },
	});
});
```

`createAnalytics({ gtmId, sgtm, serverEvents })` builds the proxy and the sender on **one** runtime and returns `{ handle, send }`; that is what the Astro integration uses. `serverEvents: false` turns the sender off silently, for a site that only proxies. `createProxyHandler(options)` is `handle` alone, `createServerEvents(options)` is `send` alone.

An event is sent once. No vendor downstream deduplicates a repeated event, and a `fetch` that fails cannot be told apart from one that arrived and lost its answer, so there is no retry.

## c15t

The site owns its consent configuration: the policy mode (opt-in or opt-out), the categories, the labels, the theme and the dialog's copy live in the site, next to the banner (`src/components/ui/cookie-consent/` on our sites). This package has no preset and no opinion about them.

What it does provide is the container script and the cookies a withdrawal deletes in the browser:

```ts
// src/components/ui/cookie-consent/client.ts
import { gtmScripts } from "@numoteq/analytics-kit/c15t";
import type { C15tClientOptionsExtension } from "c15t/astro";

export default {
	scripts: gtmScripts(), // [] on the server, one script in the browser
} satisfies C15tClientOptionsExtension;
```

`gtmScripts()` is `googleTagManager()` from `@c15t/integrations` with the container URL pointed at our loader: gtm.js is served first-party and the shim is installed before it. It defaults to advanced consent mode (`loadMode: "always"`, category `necessary`), where GTM loads before the visitor chooses and sends cookieless hits to our sGTM.

**`gtm.js` must load on every page, consent or not.** That is the default for a reason: those hits are how the server learns the visitor's consent (see [Cookie cleanup](#cookie-cleanup)). A site that switched to `loadMode: "after-consent"` would stop sending hits before a choice, and the server would have nothing to clean up with.

The client entrypoint holds this and, on a site that records its visitors' choices, `callbacks: recordChoices(…)` from [`@numoteq/emdash-kit`](../emdash-kit#visitor-choices). No per-site cookie deletion, no custom revocation code.

The browser deletions come from the same lists the server expires:

```ts
import { marketingCookies, measurementCookies } from "@numoteq/analytics-kit/c15t";

clearOnRevocation: {
	measurement: { cookies: [...measurementCookies] },
	marketing: { cookies: [...marketingCookies] },
},
```

Withdrawing `measurement` deletes `_ga`, `_ga_*` and `_gid`, withdrawing `marketing` deletes `_gcl_*`, `_fbp`, `_fbc` and `_gtmeec`, immediately and without a reload. That only reaches cookies JavaScript can see.

## Consent travels on the hit

There is one source of truth for consent, and it is the hit:

```text
c15t → GTM Consent Mode → gcs on every GA4 hit → our proxy and sGTM read the same value
```

- **`gcs` is Google's**, `G1` then `ad_storage` then `analytics_storage`: `1` granted, `0` denied, `-` unset. `ad_storage` is our `marketing`, `analytics_storage` our `measurement`.
- **The proxy never decides for sGTM.** It forwards the hit to sGTM unchanged, headers and cookies included, and sGTM decides what leaves it. Only what would go to Google past sGTM, a gateway hit without ad consent, stops in the proxy.
- **Opt-in and opt-out are the site's choice**, made once where c15t is configured. They change what c15t puts in `gcs`; neither the proxy nor sGTM has a setting for them.
- **A site needs `measurement` and `marketing`** in its categories: they are the two storages whose cookies are forwarded and expired. Further categories stay in the browser and never reach sGTM.

## Cookie cleanup

Consent that is not granted leaves the analytics and marketing cookies behind: GTM's GA4 client sets `FPID` `HttpOnly`, so JavaScript can neither read nor delete it, and GA sets `_ga` on the registrable domain. The package expires these cookies **on the server**, on the answer to the hit that carries the denial.

- **Measurement:** `_ga`, `_ga_*`, `_gid`, `FPID`, `FPLC`, `FPGSID`.
- **Marketing:** `_gcl_*`, `_fbp`, `_fbc`, and the rest of the forwarded ads allowlist (`FPAU`, `FPGCL*`, `_gtmeec`, `sznaiid`, `hg_ocm_id`, `_dm_session_attributes`). Seznam's `sid` and `udid` are forwarded but never expired: their names are too generic to delete a cookie by name.

The consent comes from the hit itself: the `gcs` query parameter, or the body of a POST hit. Only an explicit `0` expires anything. A hit with no `gcs`, with `-`, or with a value we cannot read deletes nothing: the visitor's next hit does the work, and a page response (which carries no hit) expires nothing.

Each expiry is appended twice, so the parent-domain cookie dies too: once without `Domain` (the host-only cookie) and once with `Domain=<eTLD+1>` of the request host (`www.example.com` → `example.com`). Existing `Set-Cookie` headers are kept, the body is not touched, and nothing outside the lists is expired, `c15t*` cookies least of all.

A site on a subdomain of a domain it shares with others (`pine.plzen.eu`) would delete the cookies of its neighbours that way. It passes `cookieScope` to `createProxyHandler` or `createAnalytics`:

```ts
cookieScope: { domain: "pine.plzen.eu", ownOnParent: ["_ga_6VJM9RBR3J"] },
```

`domain` replaces the registrable domain; the site's tags must set their cookies there too (`cookie_domain` in the Google tag and in the GA4 client of sGTM). A cookie sGTM still sets on the parent domain moves to `domain` in the proxy: its GA4 client puts `FPLC` there whatever the setting says. `ownOnParent` lists the exact names to expire on the parent domain as well, for cookies the site left there before. Only `_ga_<GA4 id>`, `FPID` and `FPLC` are accepted, never `_ga`, which every GA4 property under the parent shares. List `FPID` or `FPLC` only when no other site under the parent uses server-side GTM.

Sites must **not** implement their own cookie deletion, in JavaScript or in another middleware. This is the one shared mechanism; per-site deletions drift and cannot reach `HttpOnly` cookies. The browser half is `clearOnRevocation` built from the same lists, so imports `@numoteq/analytics-kit/c15t` and nothing else.

Other frameworks get the pure helper and append the values to their own response:

```ts
import { expiredCookieHeaders, consentOfHit } from "@numoteq/analytics-kit";

const consent = consentOfHit(target, body);
for (const header of expiredCookieHeaders(request.headers.get("cookie"), consent, host)) {
	response.headers.append("set-cookie", header);
}
```

`expiredCookieHeaders(cookieHeader, consent, host)` takes `{ measurement, marketing }` booleans, exactly the c15t categories, and returns the `Set-Cookie` values (empty when there is nothing to expire). `consentOfHit(target, body?)` turns a hit into those booleans. `expireUnconsentedCookies(response, request, consent)` appends them to a `Response`. Both take a `cookieScope` as an optional last argument.

The domain is a small heuristic, not the Public Suffix List: it handles `www.` and the usual two-label suffixes such as `co.uk` or `com.au`, so country domains like `example.cz` are right. Rare multi-label public suffixes, and a host that is itself a public suffix, are not detected; `localhost` and IP literals get only the host-only expiry.

## Limits

- Ads requests the gateway does not route, and other vendors' scripts such as the Meta pixel, go to their own domains, where an ad blocker can stop them.
- Google Ads gets no cookieless consent pings, so it cannot model the conversions of visitors who refused.
- The shim hooks `fetch` with a string or `URL`, `sendBeacon` and the `src` of script and image elements. It does not hook `XMLHttpRequest`, `setAttribute("src")` or `fetch(new Request(…))`. A script you add to the page must send through the hooked channels to be proxied.
- The token is obfuscation, not encryption: the shim carries everything needed to decode it. It defeats static URL patterns and authenticates nothing.
- The proxy reads the consent only from the hit (`gcs`), to expire cookies and to stop gateway hits. A hit without a `gcs` counts as allowed, so keep consent mode and your CMP as they are.

## Development

```sh
pnpm test
pnpm typecheck
pnpm build
```

`tests/fixtures/gtm-excerpt.js.txt` holds verbatim excerpts of a real `gtm.js` covering every place the container host appears.
