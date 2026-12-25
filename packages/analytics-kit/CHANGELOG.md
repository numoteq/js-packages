# @numoteq/analytics-kit

## 3.0.3

### Patch Changes

- ddabda6: With `cookieScope.domain`, a cookie sGTM sets on the parent domain is set on the site's own domain instead. Google's GA4 client puts `FPLC` on the registrable domain whatever its settings say, so the other sites under a shared domain got it and withdrawing the consent did not remove it.

## 3.0.2

### Patch Changes

- e46eada: A redirect from Google's tag gateway in place of `gtm.js` is retried like a failure. The proxy used to pass it to the browser, which left the site's domain for the script, or lost it to a blocker, and kept the redirect for 15 minutes.

## 3.0.1

### Patch Changes

- 1a20193: An empty successful answer keeps its status even when it is typed as a page. Google's tag gateway answers the container's own usage pixel (`/a`) with an empty `200` typed `text/html`, and since 2.4.0 the proxy turned each of them into a `502`. No hit was lost, but the errors hid what a `502` is for: sGTM or Google out of reach.

## 3.0.0

### Major Changes

- fe4e6d0: Server events always carry the whole event and sGTM alone decides by consent who gets it. **Deploy the server container rules first**: `user_data` now arrives without marketing consent too, so advertising tags must fire only with `ad_storage`, and GA4, Umami and OpenPanel must drop `user_data` and `meta_ph`.

  - The hashed e-mail and phone are sent whatever the consent. Cookies and what is read from them (`client_id`, `_fbp`, `_fbc`) still follow the consent.
  - `user_data.sha256_phone_number` is the hash of the number with the leading `+`, as Google requires and Seznam documents; it was the hash of the digits alone, which Google cannot match.
  - New `meta_ph`, the hash of the digits alone, which Meta requires. Until now the Meta tag got no phone at all: it does not read `sha256_phone_number`.
  - A phone without a country code (`+` or `00`) is no longer sent.

- fe4e6d0: Google Ads gets nothing without marketing consent: a hit to the Google tag gateway whose `gcs` denies `ad_storage` is answered `204` in the proxy. sGTM still gets every hit. Google Ads therefore loses the cookieless pings it modelled conversions from.

### Minor Changes

- fe4e6d0: New `cookieScope` option of `createProxyHandler` and `createAnalytics` for a site on a domain it shares with other sites, such as `pine.plzen.eu`: the cookie cleanup expires cookies on the site's own domain, and on the parent only the exact names the site lists. Without the option nothing changes.
- fe4e6d0: A hit is delivered even when the visitor leaves the page before sGTM answers. From compatibility date 2026-11-17 Workers cancel the request's work by default, and such hits would be lost. The handler takes the Worker's `ctx` as an optional second argument: `handler(request, ctx)`. The Astro integration passes it itself.
- fe4e6d0: Requests for Google's scripts no longer carry the visitor's address, cookies, city or page URL, only the country and region Google needs for the consent defaults. Hits are unchanged.
- fe4e6d0: Every failed upstream is logged, 4xx and 5xx answers of sGTM and Google included, as one structured line with `path`, `status` and `durationMs`, at most once a minute per path and status. Lost server events are logged one by one with `event`, `status` and `durationMs`. Logs no longer hold a URL's query, nor what sGTM answered. A filter on the old text `analytics upstream unavailable` needs the new one, `analytics upstream failed`.

### Patch Changes

- fe4e6d0: Scripts keep the same URL from page to page, so the browser caches them instead of downloading `gtag.js` (about 200 kB) again on every page. Hits still get a new URL each time.
- fe4e6d0: The browser caches the loader for 5 minutes on every answer. Cloudflare raised it to the zone's Browser Cache TTL, 4 hours by default, on answers from the Cache API, so a published container reached some visitors hours late.
- fe4e6d0: A server event no browser caused, such as one from a webhook, is sent as `Mozilla/5.0 (compatible; numoteq-analytics-kit)`. Umami took the runtime's own User-Agent (`node`) for a bot and dropped the event.
- fe4e6d0: Tag Assistant and the web container's Preview can load through the proxy: Google's debug scripts, which the tag gateway answers with 400, load from `www.googletagmanager.com`, in a debugged page only.

## 2.4.0

### Minor Changes

- 7a6392c: The proxy reaches only sGTM and Google's tag gateway. Update every site on 2.2.0 or newer.

  - `/_gext` is gone. Ads requests that the tag gateway does not route go from the browser straight to Google; gateway and sGTM requests stay first-party.
  - From the browser, sGTM is reachable only at `/g/collect`; the Data Client's `/data` answers 400. Server events are unaffected.
  - A proxied URL cannot be opened as a page or in a frame, and an HTML, XML, SVG or PDF answer is passed on without its body.
  - On Node, an answer no longer keeps the `content-encoding` and `content-length` of the compressed body it replaced.

## 2.3.0

### Minor Changes

- c42466c: Add optional `google` upstream override (`AnalyticsOptions.google`, Astro `googleVar` defaulting to `ANALYTICS_GOOGLE_UPSTREAM`) so tests and labs can route Google tag gateway and `/_gext` requests to `<base>/<original host><path>` instead of real Google. The `GOOGLE_HOSTS` allowlist is unchanged; omitting the option keeps behaviour identical to before, and an invalid override logs a warning and fails closed with 502.

### Patch Changes

- 7245dad: Heureka's `hg_ocm_id` cookie reaches sGTM with the other ad cookies, as a marketing cookie that is expired without marketing consent, so the experimental Heureka conversion tag can match the order.

## 2.2.0

### Minor Changes

- fe44499: Google's ad and measurement requests go through the site too, whatever the container or the Google tag is set up to send. The loader takes the container from Google tag gateway (`gtm-<id>.fps.goog`) under `/_gtg`, so Google's code builds the endpoints the gateway routes (Ads `ccm/collect` among them) as first-party paths; the remaining Google measurement hosts in served scripts become `/_gext/<host>`, forwarded only to an allowlist. The shim encodes both like the sGTM hits, and the Worker forwards them with the visitor's IP and location. Sites change nothing; sGTM no longer serves the container.

## 2.1.1

### Patch Changes

- dc71436: Docs only, no code change: the consent categories are described as the ones our sites configure in c15t, now that the package ships no preset, and the proxy section no longer claims it never re-reads consent (`consentOfHit` reads `gcs` from the hit to expire the cookies the visitor did not allow).

## 2.1.0

### Minor Changes

- 84e5e34: Cookie cleanup reads consent from the hit (`gcs`) instead of parsing c15t's cookie, the preset is gone and the consent configuration belongs to the site, and the browser deletion lists are exported.

## 2.0.0

### Major Changes

- 74a275b: Drop astro 6 support: the `astro` peer range moves from `>=6` to `>=7.4.7`. Two of the advisories this release covers are fixed only in the 7.x line — the string tag name filter (7.4.5) and the `/_image` path check of `@astrojs/node` (7.4.7, GHSA-r3h5-4585-7x3w) — and the astro 6 line ends at 6.4.8, so no 6.x release carries the `/_image` fix. A site on astro 6 now gets a peer conflict instead of an install that keeps a vulnerable astro. Upgrade to astro 7.4.7 or later to use this version; `@astrojs/cloudflare` 13 and 14 stay supported.

## 1.5.0

### Minor Changes

- c3d673a: Forward the cookies Sklik and Google Ads server tags read to sGTM: `sznaiid`, `_dm_session_attributes`, and Seznam's `sid` and `udid` from `sul.js`. `sid` and `udid` pass only in Seznam's value format, so a site's own `sid` session cookie never reaches sGTM, and they are never expired by name. All four count as ad storage.

## 1.4.0

### Minor Changes

- 862c8e4: expire non-consented analytics and marketing cookies, incl. HttpOnly FPID/FPLC, on every server response, and clear the browser-readable ones immediately on withdrawal through c15t's `clearOnRevocation` in `c15tPreset()`

## 1.3.0

### Minor Changes

- 8fbf92c: Server events now go to the Stape Data Client instead of the Measurement Protocol client: one flat JSON event per request, POSTed to `/data` by default, with `event_name`, `page_location`, `client_id`, `ip_override`, `user_agent`, the event params as top-level event data, `x-ga-gcs` (in the body and the request header), `user_data` and `_fbp`/`_fbc` under the same consent rules as before. The Measurement Protocol only fields (`timestamp_micros`, `events[]`, the `consent` object) and the `gcs` query parameter are gone.

  The server container needs the Data Client (`stape-io/data-client`, managed by `terraform-analytics`) installed; a container with only the Measurement Protocol client answers `400` to these hits. Rename the client's path in `serverEvents.path` if you changed it from `/data`.

## 1.2.2

### Patch Changes

- b28fe13: Drop the leftovers of several upstreams: the `PREFIX`, `PREFIXES` and `UpstreamName` exports are removed (use `SGTM_PREFIX`), and the proxy keeps one optional sGTM client instead of a map of upstreams. Behaviour is unchanged.

## 1.2.1

### Patch Changes

- f2bfb3e: Remove the `apiSecret` and `apiSecretVar` options: server events go to our sGTM, which forwards them to GA4 like browser hits and never needs Google's Measurement Protocol `api_secret`.

## 1.2.0

### Minor Changes

- 31910c0: Server events no longer carry GA4 settings: the `measurementId` and `measurementIdVar` options, `session_id` and `measurement_id` in the hit, and the `sessionIdOf` export are removed. The sender instead forwards the visitor's consented analytics cookies (`_ga`, `_ga_*`, … with `measurement`, ad cookies with `marketing`) and the `x-forwarded-for` and `user-agent` headers, so the server container reads the session and the destinations are configured there alone. The send timeout now also covers reading the body of a refused hit, and `GtmScriptOptions` no longer offers `dataLayer`, which the loader would not follow.

## 1.1.0

### Minor Changes

- 4b36a26: Remove the browser OpenPanel upstream and session-replay transport: `OPENPANEL_UPSTREAM`, the `openpanel` and `openpanelBinding` options, `OPENPANEL_PREFIX`, `/_op`, and plain SDK script serving. OpenPanel remains a destination through sGTM; the sGTM proxy and server events are unchanged.

## 1.0.0

### Major Changes

- First release. Succeeds `@numoteq/sgtm-proxy`: the same first-party proxy now routes `/_sgtm` to sGTM and `/_op` to OpenPanel, forwards every header including `cf-*`, keeps the analytics cookie allowlist for sGTM, sends no cookies to OpenPanel, and gives OpenPanel the visitor's address in `openpanel-client-ip`.
- `@numoteq/analytics-kit/server`: server-originated events through the Measurement Protocol client of our sGTM, enriched with the visitor's IP, user agent and page, the `_ga` client id and the `_ga_<id>` session id of the configured measurement id, `_fbp`/`_fbc`, and SHA-256 hashed e-mail and phone. Identifiers travel only with the consent they belong to (analytics storage for the GA cookies, marketing for the Meta ones and the hashes); the IP, the user agent and the page stay the open part of the hit. Consent goes as `gcs`. Sent once, never retried.
- `@numoteq/analytics-kit/astro`: the `analytics()` integration, which serves the proxy and sets `locals.analytics.event()`.
- `createAnalytics()` builds the proxy and the sender on one runtime, which is what the integration uses; `createProxyHandler()` and `createServerEvents()` are the same parts on their own.
- `@numoteq/analytics-kit/c15t`: `c15tPreset()` and `gtmScripts()`, the container script that loads through the proxy with the shim in front.
- `@numoteq/analytics-kit/client`: `loaderPath(host)` and the prefix constants, with no dependencies.
