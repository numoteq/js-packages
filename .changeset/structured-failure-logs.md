---
"@numoteq/analytics-kit": minor
---

Every failed upstream is logged, 4xx and 5xx answers of sGTM and Google included, as one structured line with `path`, `status` and `durationMs`, at most once a minute per path and status. Lost server events are logged one by one with `event`, `status` and `durationMs`. Logs no longer hold a URL's query, nor what sGTM answered. A filter on the old text `analytics upstream unavailable` needs the new one, `analytics upstream failed`.
