---
"@numoteq/analytics-kit": minor
---

A hit is delivered even when the visitor leaves the page before sGTM answers. From compatibility date 2026-11-17 Workers cancel the request's work by default, and such hits would be lost. The handler takes the Worker's `ctx` as an optional second argument: `handler(request, ctx)`. The Astro integration passes it itself.
