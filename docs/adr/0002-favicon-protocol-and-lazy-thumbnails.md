# 0002: Custom `evermark-icon` Protocol and Lazy-Loaded Thumbnails

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Even though favicons were already deduplicated in SQLite's `icons` table, `query_bookmarks` undid that deduplication on every search, filter, or folder switch:
1. It base64-encoded icon blobs inside `stmt.query_map` *before* filtering rows out in Rust.
2. It embedded the full `iconUri` data URI on every matching `BookmarkRow`, duplicating identical icons across the JSON IPC payload and forcing the WebView to parse duplicate `data:` URLs.
3. It joined `thumbnails` and shipped `thumbnailUri` on every row even though covers are only displayed in the inspector.

## Decision

1. **Filter before media lookup:** Push `CollectionFilter::Folder` into SQL (`WHERE b.folder_id IN (...)`) to use `idx_bookmarks_folder_id`, and defer media resolution until after filtering.
2. **Custom `evermark-icon` URI scheme:**
   - Expose `iconId: Option<i64>` on `BookmarkRow` for binary icons stored in SQLite (external URL icons remain in `iconUri`).
   - Register Tauri's `evermark-icon` protocol in `src/gui.rs` backed by `db::get_icon_by_id`, returning `content-type: <mime>` and `cache-control: private, max-age=31536000, immutable`.
   - Build URLs via `iconProtocolUrl()` (`evermark-icon://localhost/<id>?v=<gen>` on macOS/Linux, `http://evermark-icon.localhost/<id>?v=<gen>` on Windows) and bump `state.dbGeneration` in `reloadAll()` for cache busting across database switches.
   - Make `UpdateBookmarkInput.icon_uri` and `thumbnail_uri` patch-optional (`Option<Option<String>>`) so metadata-only edits preserve existing media IDs.
3. **Lazy-loaded thumbnails:**
   - Replace `thumbnailUri` on `BookmarkRow` with `hasThumbnail: bool` (`b.thumbnail_id IS NOT NULL`) and drop `LEFT JOIN thumbnails` from list/lookup queries.
   - Add the `get_bookmark_thumbnail` Tauri command and fetch covers lazily in `ui/src/inspector.ts` with an in-memory `thumbnailCache` cleared on `reloadAll()`.

## Alternatives Considered

- **Deduplicated `{ bookmarks, icons }` IPC map:** Simpler than a custom protocol, but still base64-encodes and re-transmits icon payloads over IPC on every query and prevents native WebView image caching.
- **Inline data URIs:** Keeps the backend slightly simpler, but scales poorly with hundreds/thousands of bookmarks sharing common domains.

## Consequences

- **Positive:** `query_bookmarks` sends near-zero image bytes over IPC, eliminates redundant base64 encoding, and leverages native WebView HTTP caching for favicons. Covers are only fetched when a bookmark with `hasThumbnail = true` is inspected.
- **Trade-off:** First time a bookmark with a cover is opened in the inspector incurs one lightweight `get_bookmark_thumbnail` IPC call; Windows requires the `http://evermark-icon.localhost/...` URL form.
