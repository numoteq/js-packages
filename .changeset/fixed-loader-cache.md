---
"@numoteq/analytics-kit": patch
---

The browser caches the loader for 5 minutes on every answer. Cloudflare raised it to the zone's Browser Cache TTL, 4 hours by default, on answers from the Cache API, so a published container reached some visitors hours late.
