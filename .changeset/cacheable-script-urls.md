---
"@numoteq/analytics-kit": patch
---

Scripts keep the same URL from page to page, so the browser caches them instead of downloading `gtag.js` (about 200 kB) again on every page. Hits still get a new URL each time.
