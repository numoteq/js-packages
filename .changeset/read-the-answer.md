---
"@numoteq/emdash-kit": patch
---

`recordChoices()` reads the server's answer. Chromium kept the request open until then, so a page that sent a choice never became idle for tools that wait for the network, such as Playwright's `networkidle`.
