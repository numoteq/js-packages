---
"@numoteq/analytics-kit": patch
---

A redirect from Google's tag gateway in place of `gtm.js` is retried like a failure. The proxy used to pass it to the browser, which left the site's domain for the script, or lost it to a blocker, and kept the redirect for 15 minutes.
