# Desktop library management

Open **Library tools** in the desktop sidebar. The same library and playback queue are used by the album browser and the tools dialog.

## Browse and smart playlists

- Filter tracks by artist, genre, decade, favorite status, minimum rating and time since import. Play results starts a queue in the displayed order and includes all matching pages.
- Smart playlists store the name and filter rules in the active library database. Selecting one recomputes its membership against the library and ratings currently loaded by the app. Search terms and special views are temporary.
- Recently added orders tracks by the date Musical imported them. Libraries created before import dates were recorded retain their original track IDs and have unknown dates for pre-existing entries.
- Duplicate candidates share a normalized title and artist and have durations within two seconds. Both files remain available for comparison. The results show their file paths.
- The maintenance views show tracks with missing title, artist, album, genre or year tags, tracks in an album without artwork, and tracks with neither embedded lyrics nor a readable LRC sidecar. A sidecar is also available from the Lyrics tab in desktop track details.
- Select tracks to edit their common artist, album, genre and year fields together. Preview each file's original and proposed values before writing. The result lists failures and offers an undo for every successful file. Undo restores the original values of changed fields, including empty tags and the original date text; a file changed again after the write is skipped. Successful writes and undos are reindexed. You can undo the last successful batch until you close Library tools, even after clearing the selection or switching tabs.

## Playlists and backups

- Import an M3U or M3U8 file to create an editable Musical playlist. UTF-8 and byte-order-marked Unicode files are supported. Relative paths are resolved against the imported file’s folder. Order, repeated entries and missing paths are preserved. Remote URLs stay unresolved.
- Export an existing playlist as M3U or M3U8. Musical writes a UTF-8 extended M3U header followed by paths in playlist order. Resolved tracks use absolute paths.
- Relink replaces one missing entry with a scanned track and preserves its position and other entries. Import an external M3U or M3U8 first to create an editable copy. The batch repair view collects missing entries from editable Musical playlists and orphaned favorites and ratings, then lists candidate scanned files with matching file names. Choose each match explicitly, including when only one candidate exists. Applying the selected mappings updates all matching editable playlists and transfers their favorite and rating records. M3U and PLS files are never rewritten by batch repair.
- A JSON backup contains the playlist definitions, smart rules, favorites, ratings, sidebar preference, locale, theme and automatic-update setting. The archive stores no audio files or cached artwork binaries. Image references under the original library can be recovered if those images are present under the same relative paths in the target library.
- To restore, scan the target music root first. Musical previews each playlist, smart playlist, favorite and rating record that will be added or overwritten, and lists unmatched tracks referenced by playlist entries or favorite and rating records. Repeated paths appear once. Canceling this preview makes no changes. The selected backup is checked again before restore. Local track IDs identify tracks by their relative paths, so retaining that folder structure carries favorites and ratings to another drive. Existing static playlists are preserved. A conflicting imported definition is saved under a separate ID. Matching smart playlist IDs and favorite and rating records receive the backed-up values. Missing track references remain available for later relinking, and their IDs appear after the reload. Musical reloads to apply appearance settings. The target library location and deployment settings for remote access and MCP are controlled independently.

## Automatic updates

For an existing library, scan once or enable automatic updates to include external lyrics in filters and search. The watcher tracks additions, changes and removals of matching LRC files. When a track has no embedded lyrics, its indexed text comes from the sidecar.

Enable **Automatically update the library when files change** under **Files and backups**. While the desktop app is running, it checks the active folder every ten seconds and reindexes new, removed or modified audio files after two stable samples. The current library is refreshed on completion. An unavailable root or an unreadable directory only delays the next update.

The backend serializes scans and tag writes to the active library. Import dates and per-track metadata are added in a new table within the existing SQLite schema, retaining existing playlists and user-state records.
