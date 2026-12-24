---
"@numoteq/emdash-kit": minor
---

`page-check` no longer takes the content of a field no page reads for a fault of the draft. Both tools name such fields once, in `fields_not_on_page`, and the draft check leaves their content out before it counts. A field is told apart from one with a broken element by a plain paragraph put into it in memory. Blank layout blocks are no fault either.

`page-check__rich_text` tells the elements of all places apart in four renders instead of up to 24, reads the database over the request's own connection, which sends queries made together in one round trip, and no longer tries plugin elements with made-up values, which could break the page or make the site call other services. A draft with an element that breaks the page while it is sent gets an answer instead of an internal error.

The descriptions of both tools changed, so an administrator has to allow the plugin's MCP tools again.
