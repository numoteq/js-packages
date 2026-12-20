---
"@numoteq/analytics-kit": minor
---

Add optional `google` upstream override (`AnalyticsOptions.google`, Astro `googleVar` defaulting to `ANALYTICS_GOOGLE_UPSTREAM`) so tests and labs can route Google tag gateway and `/_gext` requests to `<base>/<original host><path>` instead of real Google. The `GOOGLE_HOSTS` allowlist is unchanged; omitting the option keeps behaviour identical to before, and an invalid override logs a warning and fails closed with 502.
