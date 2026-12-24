---
"@numoteq/analytics-kit": patch
---

A server event no browser caused, such as one from a webhook, is sent as `Mozilla/5.0 (compatible; numoteq-analytics-kit)`. Umami took the runtime's own User-Agent (`node`) for a bot and dropped the event.
