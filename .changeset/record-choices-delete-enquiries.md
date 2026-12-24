---
"@numoteq/emdash-kit": minor
---

- `@numoteq/emdash-kit/visitor-choices` keeps a record of every cookie choice in the site's own database: a random ID, the time, what was allowed and the exact text the banner showed, without an IP address or browser. A choice the server did not get is sent again, an administrator finds and deletes records by the visitor's ID, and records are deleted after 4 years.
- `@numoteq/emdash-kit/entry-retention` deletes the entries of the listed collections, such as enquiries, for good a set number of months after they were created, with their revisions and what else quotes them.
