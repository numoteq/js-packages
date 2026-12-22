---
"@numoteq/analytics-kit": minor
---

The proxy reaches only sGTM and Google's tag gateway. Update every site on 2.2.0 or newer.

- `/_gext` is gone. Ads requests that the tag gateway does not route go from the browser straight to Google; gateway and sGTM requests stay first-party.
- From the browser, sGTM is reachable only at `/g/collect`; the Data Client's `/data` answers 400. Server events are unaffected.
- A proxied URL cannot be opened as a page or in a frame, and an HTML, XML, SVG or PDF answer is passed on without its body.
- On Node, an answer no longer keeps the `content-encoding` and `content-length` of the compressed body it replaced.
