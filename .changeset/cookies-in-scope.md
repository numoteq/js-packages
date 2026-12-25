---
"@numoteq/analytics-kit": patch
---

With `cookieScope.domain`, a cookie sGTM sets on the parent domain is set on the site's own domain instead. Google's GA4 client puts `FPLC` on the registrable domain whatever its settings say, so the other sites under a shared domain got it and withdrawing the consent did not remove it.
