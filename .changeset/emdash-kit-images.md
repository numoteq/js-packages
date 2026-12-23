---
"@numoteq/emdash-kit": minor
---

Add `@numoteq/emdash-kit/images`, a limit on what Cloudflare Images bills. `images()` after `emdash()` in `astro.config.mjs` leaves every image five widths, on the pages and at the image endpoint; any other size redirects to the width that covers it. The endpoint serves whole images, so crops belong to CSS.
