---
"@numoteq/analytics-kit": minor
---

New `cookieScope` option of `createProxyHandler` and `createAnalytics` for a site on a domain it shares with other sites, such as `pine.plzen.eu`: the cookie cleanup expires cookies on the site's own domain, and on the parent only the exact names the site lists. Without the option nothing changes.
