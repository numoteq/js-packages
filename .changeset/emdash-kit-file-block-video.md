---
"@numoteq/emdash-kit": minor
---

- `@numoteq/emdash-kit/file-block` adds the `file` block to the rich text editor: a document picked from the Media Library, with its name, address and size stored in the block on every save. The site renders it with its own component and can translate the editor's labels.
- `@numoteq/emdash-kit/video` recognises YouTube and Vimeo embeds (`videoPlayer`) and serves YouTube thumbnails from the site itself (`youtubeThumbnail`), so nothing loads from those services before the visitor plays the video.
