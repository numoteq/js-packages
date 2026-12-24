---
"@numoteq/analytics-kit": patch
---

An empty successful answer keeps its status even when it is typed as a page. Google's tag gateway answers the container's own usage pixel (`/a`) with an empty `200` typed `text/html`, and since 2.4.0 the proxy turned each of them into a `502`. No hit was lost, but the errors hid what a `502` is for: sGTM or Google out of reach.
