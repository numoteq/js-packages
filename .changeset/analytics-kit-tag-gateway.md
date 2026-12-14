---
"@numoteq/analytics-kit": minor
---

Google's ad and measurement requests go through the site too, whatever the container or the Google tag is set up to send. The loader takes the container from Google tag gateway (`gtm-<id>.fps.goog`) under `/_gtg`, so Google's code builds the endpoints the gateway routes (Ads `ccm/collect` among them) as first-party paths; the remaining Google measurement hosts in served scripts become `/_gext/<host>`, forwarded only to an allowlist. The shim encodes both like the sGTM hits, and the Worker forwards them with the visitor's IP and location. Sites change nothing; sGTM no longer serves the container.
