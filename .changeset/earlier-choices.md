---
"@numoteq/emdash-kit": patch
---

A cookie choice made more than 30 days before the site started to keep records is recorded too. `recordChoices()` counted the month it keeps an unsent choice for from the choice itself, so it dropped such a choice instead of sending it.
