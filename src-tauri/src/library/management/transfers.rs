use crate::{app_settings, atomic_file};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Component, Path, PathBuf},
};
use tauri::{AppHandle, Url};
use unicode_normalization::UnicodeNormalization;

use super::{load_smart_playlists, lock_file_updates, save_smart_playlists, SmartPlaylist};
use crate::library::{
    current_library_root, load_track_file_path_from_connection, open_database,
    open_database_for_read,
    playlist::{
        editable_playlist_file_for_id, load_all_tracks_by_playlist_path,
        load_playlist_file_best_effort, lock_playlist_mutations, normalize_lexical_path,
        playlist_file_path_for_id, unique_generated_playlist_id, write_playlist_file,
    },
    playlist_dir_for_root, playlist_track_path, required_app_database_path, to_error_string,
    unix_timestamp_millis, PlaylistFile, M3U_EXTENSIONS, PLAYLIST_EXTENSION,
};

const BACKUP_VERSION: u8 = 1;

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct AppearancePreferences {
    pub locale: Option<String>,
    pub theme: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct BackupSettings {
    sidebar_collapsed: bool,
    automatic_library_updates: bool,
    appearance: AppearancePreferences,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct UserTrackState {
    track_uuid: String,
    favorite: bool,
    rating: Option<i64>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryBackup {
    version: u8,
    playlists: Vec<PlaylistFile>,
    smart_playlists: Vec<SmartPlaylist>,
    track_states: Vec<UserTrackState>,
    settings: BackupSettings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestoreResult {
    appearance: AppearancePreferences,
    playlists: usize,
    track_states: usize,
    unmatched_track_ids: Vec<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestorePreviewItem {
    kind: &'static str,
    id: String,
    name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RestorePreview {
    fingerprint: String,
    added: Vec<RestorePreviewItem>,
    overwritten: Vec<RestorePreviewItem>,
    missing: Vec<RestorePreviewItem>,
    unchanged: Vec<RestorePreviewItem>,
}

fn read_backup(path: &Path) -> Result<(LibraryBackup, String), String> {
    validate_backup_path(path)?;
    let bytes = fs::read(path).map_err(to_error_string)?;
    let backup: LibraryBackup =
        serde_json::from_slice(&bytes).map_err(|_| "libraryExtra.invalidBackup".to_owned())?;
    validate_backup(&backup)?;
    Ok((backup, format!("{:x}", Sha256::digest(&bytes))))
}

fn preview_item(kind: &'static str, id: &str, name: &str) -> RestorePreviewItem {
    RestorePreviewItem {
        kind,
        id: id.to_owned(),
        name: name.to_owned(),
    }
}

fn seal_restore_preview(mut preview: RestorePreview) -> Result<RestorePreview, String> {
    let bytes = serde_json::to_vec(&preview).map_err(to_error_string)?;
    preview.fingerprint = format!("{:x}", Sha256::digest(bytes));
    Ok(preview)
}

fn build_restore_preview(
    backup: &LibraryBackup,
    fingerprint: String,
    root: &Path,
    connection: &Connection,
) -> Result<RestorePreview, String> {
    let current_playlists = read_playlists(root)?
        .into_iter()
        .map(|playlist| (playlist.id.clone(), playlist))
        .collect::<HashMap<_, _>>();
    let current_smart = load_smart_playlists(connection)?
        .into_iter()
        .map(|playlist| playlist.id)
        .collect::<HashSet<_>>();
    let current_states = read_track_states(connection)?
        .into_iter()
        .map(|state| state.track_uuid)
        .collect::<HashSet<_>>();
    let mut tracks = HashSet::new();
    let mut query = connection
        .prepare("SELECT uuid FROM tracks")
        .map_err(to_error_string)?;
    let rows = query
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(to_error_string)?;
    for id in rows {
        tracks.insert(id.map_err(to_error_string)?);
    }
    let mut preview = RestorePreview {
        fingerprint,
        added: Vec::new(),
        overwritten: Vec::new(),
        missing: Vec::new(),
        unchanged: Vec::new(),
    };
    let mut missing_ids = HashSet::new();
    for playlist in &backup.playlists {
        let item = preview_item("playlist", &playlist.id, &playlist.name);
        if current_playlists.get(&playlist.id) == Some(playlist) {
            preview.unchanged.push(item);
        } else {
            preview.added.push(item);
        }
    }
    for playlist in &backup.smart_playlists {
        let item = preview_item("smartPlaylist", &playlist.id, &playlist.name);
        if current_smart.contains(&playlist.id) {
            preview.overwritten.push(item);
        } else {
            preview.added.push(item);
        }
    }
    for state in &backup.track_states {
        let item = preview_item("trackState", &state.track_uuid, &state.track_uuid);
        if !tracks.contains(&state.track_uuid) {
            if missing_ids.insert(state.track_uuid.clone()) {
                preview.missing.push(item);
            }
        } else if current_states.contains(&state.track_uuid) {
            preview.overwritten.push(item);
        } else {
            preview.added.push(item);
        }
    }
    for playlist in &backup.playlists {
        for path in &playlist.track_paths {
            let Some(id) = super::batch_relink::missing_id(root, path) else {
                continue;
            };
            if !tracks.contains(&id) && missing_ids.insert(id.clone()) {
                preview
                    .missing
                    .push(preview_item("playlistTrack", &id, &id));
            }
        }
    }
    Ok(preview)
}

pub(crate) fn preview_restore_backup(
    app: &AppHandle,
    path: &Path,
) -> Result<RestorePreview, String> {
    let (backup, fingerprint) = read_backup(path)?;
    let _file_guard = lock_file_updates()?;
    let _playlist_guard = lock_playlist_mutations()?;
    let root = current_library_root(app)?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    seal_restore_preview(build_restore_preview(
        &backup,
        fingerprint,
        &root,
        &connection,
    )?)
}

fn is_m3u(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            M3U_EXTENSIONS
                .iter()
                .any(|item| extension.eq_ignore_ascii_case(item))
        })
}

pub(crate) fn import_m3u(app: &AppHandle, path: &Path) -> Result<String, String> {
    let _guard = lock_playlist_mutations()?;
    if !is_m3u(path) {
        return Err("libraryExtra.invalidM3u".to_owned());
    }
    let root = current_library_root(app)?;
    let bytes = fs::read(path).map_err(to_error_string)?;
    let text = match encoding_rs::Encoding::for_bom(&bytes) {
        Some((encoding, length)) => encoding
            .decode_without_bom_handling_and_without_replacement(&bytes[length..])
            .ok_or_else(|| "libraryExtra.invalidM3u".to_owned())?,
        None => std::borrow::Cow::Borrowed(
            std::str::from_utf8(&bytes).map_err(|_| "libraryExtra.invalidM3u".to_owned())?,
        ),
    };

    let directory = playlist_dir_for_root(&root);
    fs::create_dir_all(&directory).map_err(to_error_string)?;
    let id = unique_generated_playlist_id(&directory)?;
    let playlist = PlaylistFile {
        version: 1,
        id: id.clone(),
        name: path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .unwrap_or(&id)
            .to_owned(),
        artwork_path: None,
        track_paths: import_m3u_entries(&root, path, &text),
    };
    write_playlist_file(
        &directory.join(format!("{id}.{PLAYLIST_EXTENSION}")),
        &playlist,
    )?;
    Ok(id)
}

fn import_m3u_entries(library_root: &Path, playlist_path: &Path, text: &str) -> Vec<String> {
    text.lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|entry| {
            let local_path = if entry.starts_with("file:") {
                Url::parse(entry)
                    .ok()
                    .and_then(|url| url.to_file_path().ok())
            } else if entry.contains("://") {
                None
            } else {
                let path = PathBuf::from(entry.replace('\\', "/"));
                Some(if path.is_absolute() || is_foreign_absolute(entry) {
                    path
                } else {
                    playlist_path.parent().unwrap_or(library_root).join(path)
                })
            };
            local_path
                .map(|path| {
                    let normalized = normalize_lexical_path(&path);
                    let stored = normalized.strip_prefix(library_root).unwrap_or(&normalized);
                    stored.to_string_lossy().replace('\\', "/").nfc().collect()
                })
                .unwrap_or_else(|| entry.to_owned())
        })
        .collect()
}

fn is_foreign_absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    bytes.len() > 2
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && matches!(bytes[2], b'/' | b'\\')
}

pub(crate) fn export_m3u(
    app: &AppHandle,
    playlist_id: &str,
    file_path: &Path,
) -> Result<(), String> {
    let _guard = lock_playlist_mutations()?;
    if !is_m3u(file_path) {
        return Err("libraryExtra.invalidM3u".to_owned());
    }
    if !valid_file_id(playlist_id) {
        return Err(format!("library.error.playlistNotFound\t{playlist_id}"));
    }
    let root = current_library_root(app)?;
    let source_path = playlist_file_path_for_id(&root, playlist_id)?;
    let playlist = load_playlist_file_best_effort(&root, &source_path)
        .ok_or_else(|| format!("library.error.playlistNotFound\t{playlist_id}"))?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let tracks = load_all_tracks_by_playlist_path(&root, &connection)?;
    let entries = playlist.track_paths.iter().map(|entry| {
        if let Some(track) = tracks.get(&entry.replace('\\', "/")) {
            return track.file_path.replace('\\', "/");
        }
        if Path::new(entry).is_absolute() || is_foreign_absolute(entry) || entry.contains("://") {
            return entry.clone();
        }
        root.join(entry).to_string_lossy().replace('\\', "/")
    });
    let bytes = serialize_m3u(entries)?;
    atomic_file::write(file_path, bytes.as_bytes()).map_err(to_error_string)
}

fn serialize_m3u(entries: impl IntoIterator<Item = String>) -> Result<String, String> {
    let mut playlist = "#EXTM3U\n".to_owned();
    for entry in entries {
        if entry.contains(['\r', '\n']) {
            return Err("libraryExtra.invalidM3uPath".to_owned());
        }
        playlist.push_str(&entry);
        playlist.push('\n');
    }
    Ok(playlist)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelinkRequest {
    pub playlist_id: String,
    pub original_index: usize,
    pub original_path: String,
    pub replacement_id: String,
}

pub(crate) fn relink(app: &AppHandle, request: RelinkRequest) -> Result<(), String> {
    let _guard = lock_playlist_mutations()?;
    if !valid_file_id(&request.playlist_id) {
        return Err("libraryExtra.entryChanged".to_owned());
    }
    let root = current_library_root(app)?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let (path, mut playlist) = editable_playlist_file_for_id(&root, &request.playlist_id)?;
    let entry = playlist
        .track_paths
        .get_mut(request.original_index)
        .ok_or_else(|| "libraryExtra.entryChanged".to_owned())?;
    if entry.replace('\\', "/") != request.original_path {
        return Err("libraryExtra.entryChanged".to_owned());
    }
    let tracks = load_all_tracks_by_playlist_path(&root, &connection)?;
    if tracks.contains_key(&request.original_path) {
        return Err("libraryExtra.entryChanged".to_owned());
    }
    let replacement = load_track_file_path_from_connection(&connection, &request.replacement_id)?;
    if !Path::new(&replacement).is_file() {
        return Err("libraryExtra.entryChanged".to_owned());
    }
    *entry = playlist_track_path(&root, &replacement);
    write_playlist_file(&path, &playlist)
}

pub(crate) fn save_backup(
    app: &AppHandle,
    path: &Path,
    appearance: AppearancePreferences,
) -> Result<(), String> {
    validate_backup_path(path)?;
    let _file_guard = lock_file_updates()?;
    let _playlist_guard = lock_playlist_mutations()?;
    let root = current_library_root(app)?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let settings = app_settings::load(app)?;
    let backup = LibraryBackup {
        version: BACKUP_VERSION,
        playlists: read_playlists(&root)?,
        smart_playlists: load_smart_playlists(&connection)?,
        track_states: read_track_states(&connection)?,
        settings: BackupSettings {
            sidebar_collapsed: settings.sidebar_collapsed,
            automatic_library_updates: settings.automatic_library_updates,
            appearance,
        },
    };
    let bytes = serde_json::to_vec_pretty(&backup).map_err(to_error_string)?;
    atomic_file::write(path, &bytes).map_err(to_error_string)
}

fn read_playlists(root: &Path) -> Result<Vec<PlaylistFile>, String> {
    let directory = playlist_dir_for_root(root);
    if !directory.is_dir() {
        return Ok(Vec::new());
    }
    let mut playlists = Vec::new();
    for entry in fs::read_dir(directory).map_err(to_error_string)? {
        let path = entry.map_err(to_error_string)?.path();
        if let Some(mut playlist) = load_playlist_file_best_effort(root, &path) {
            // Playlist files keep absolute cache paths at runtime. Store only
            // artwork under the library root so a backup can move with it.
            playlist.artwork_path = playlist
                .artwork_path
                .as_deref()
                .and_then(|artwork| Path::new(artwork).strip_prefix(root).ok())
                .map(|artwork| artwork.to_string_lossy().into_owned());
            playlists.push(playlist);
        }
    }
    playlists.sort_by(|left, right| {
        left.id
            .cmp(&right.id)
            .then_with(|| left.name.cmp(&right.name))
    });
    Ok(playlists)
}

fn read_track_states(connection: &Connection) -> Result<Vec<UserTrackState>, String> {
    let mut query = connection
        .prepare("SELECT track_uuid, is_favorite, rating FROM track_user_state ORDER BY track_uuid")
        .map_err(to_error_string)?;
    let rows = query
        .query_map([], |row| {
            Ok(UserTrackState {
                track_uuid: row.get(0)?,
                favorite: row.get(1)?,
                rating: row.get(2)?,
            })
        })
        .map_err(to_error_string)?;
    rows.collect::<Result<_, _>>().map_err(to_error_string)
}

fn validate_backup_path(path: &Path) -> Result<(), String> {
    if !path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return Err("libraryExtra.invalidBackup".to_owned());
    }
    Ok(())
}

fn valid_file_id(id: &str) -> bool {
    let mut components = Path::new(id).components();
    !id.is_empty()
        && !id.contains(['/', '\\', ':', '\0'])
        && matches!(components.next(), Some(Component::Normal(_)))
        && components.next().is_none()
}

fn validate_backup(backup: &LibraryBackup) -> Result<(), String> {
    let mut smart_ids = HashSet::new();
    let mut track_ids = HashSet::new();
    if backup.version != BACKUP_VERSION
        || backup.playlists.iter().any(|playlist| {
            playlist.version != 1 || playlist.name.trim().is_empty() || !valid_file_id(&playlist.id)
        })
        || backup.smart_playlists.iter().any(|playlist| {
            !valid_file_id(&playlist.id)
                || !smart_ids.insert(&playlist.id)
                || playlist.validate().is_err()
        })
        || backup.track_states.iter().any(|state| {
            state.track_uuid.is_empty()
                || !track_ids.insert(&state.track_uuid)
                || state
                    .rating
                    .is_some_and(|rating| !(1..=5).contains(&rating))
        })
    {
        return Err("libraryExtra.invalidBackup".to_owned());
    }
    Ok(())
}

pub(crate) fn restore_backup(
    app: &AppHandle,
    path: &Path,
    expected_fingerprint: &str,
) -> Result<RestoreResult, String> {
    let (backup, fingerprint) = read_backup(path)?;

    let _file_guard = lock_file_updates()?;
    let _playlist_guard = lock_playlist_mutations()?;
    let root = current_library_root(app)?;
    let existing = open_database_for_read(&required_app_database_path(app)?)?;
    let preview = seal_restore_preview(build_restore_preview(
        &backup,
        fingerprint,
        &root,
        &existing,
    )?)?;
    if preview.fingerprint != expected_fingerprint {
        return Err("libraryExtra.backupChanged".to_owned());
    }
    let unmatched_track_ids = preview
        .missing
        .into_iter()
        .map(|item| item.id)
        .collect::<Vec<_>>();
    drop(existing);
    let directory = playlist_dir_for_root(&root);
    fs::create_dir_all(&directory).map_err(to_error_string)?;
    let previous_settings = app_settings::load(app)?;
    let mut connection = open_database(&required_app_database_path(app)?)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(to_error_string)?;

    let mut created = Vec::new();
    let mut settings_applied = false;
    let count = backup.track_states.len();
    let result = (|| -> Result<RestoreResult, String> {
        restore_playlists(&root, &directory, backup.playlists, &mut created)?;
        restore_smart_playlists(&transaction, backup.smart_playlists)?;
        let now = unix_timestamp_millis()?.to_string();
        for state in backup.track_states {
            transaction
                .execute(
                    "INSERT INTO track_user_state (track_uuid, is_favorite, rating, updated_at)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(track_uuid) DO UPDATE SET is_favorite = excluded.is_favorite,
                     rating = excluded.rating, updated_at = excluded.updated_at",
                    params![state.track_uuid, state.favorite, state.rating, now],
                )
                .map_err(to_error_string)?;
        }
        app_settings::update(app, |settings| {
            settings.sidebar_collapsed = backup.settings.sidebar_collapsed;
            settings.automatic_library_updates = backup.settings.automatic_library_updates;
        })?;
        settings_applied = true;
        transaction.commit().map_err(to_error_string)?;
        Ok(RestoreResult {
            appearance: backup.settings.appearance,
            playlists: created.len(),
            track_states: count,
            unmatched_track_ids,
        })
    })();

    if result.is_err() {
        for path in created {
            if let Err(error) = fs::remove_file(&path) {
                log::error!(
                    "Could not roll back restored playlist {}: {error}",
                    path.display()
                );
            }
        }
        if settings_applied {
            if let Err(error) = app_settings::update(app, |settings| {
                settings.sidebar_collapsed = previous_settings.sidebar_collapsed;
                settings.automatic_library_updates = previous_settings.automatic_library_updates;
            }) {
                log::error!("Could not roll back backup settings: {error}");
            }
        }
    } else {
        crate::search_index::schedule_refresh(app, true);
    }
    result
}

fn restore_playlists(
    root: &Path,
    directory: &Path,
    playlists: Vec<PlaylistFile>,
    created: &mut Vec<PathBuf>,
) -> Result<(), String> {
    let mut existing_by_path = HashMap::new();
    for entry in fs::read_dir(directory).map_err(to_error_string)? {
        let path = entry.map_err(to_error_string)?.path();
        if let Some(playlist) = load_playlist_file_best_effort(root, &path) {
            existing_by_path.insert(playlist.id.clone(), playlist);
        }
    }
    for mut playlist in playlists {
        playlist.artwork_path = playlist
            .artwork_path
            .as_deref()
            .map(Path::new)
            .filter(|path| {
                path.components()
                    .all(|component| matches!(component, Component::Normal(_)))
            })
            .map(|path| root.join(path))
            .filter(|path| path.is_file())
            .map(|path| path.to_string_lossy().into_owned());

        let base_id = playlist.id.clone();
        let mut suffix = 2;
        loop {
            if existing_by_path.get(&playlist.id) == Some(&playlist) {
                break;
            }
            if playlist_file_path_for_id(root, &playlist.id).is_err()
                && !existing_by_path.contains_key(&playlist.id)
            {
                let path = directory.join(format!("{}.{PLAYLIST_EXTENSION}", playlist.id));
                write_playlist_file(&path, &playlist)?;
                created.push(path);
                existing_by_path.insert(playlist.id.clone(), playlist);
                break;
            }
            playlist.id = format!("{base_id}-restored-{suffix}");
            suffix += 1;
        }
    }
    Ok(())
}

fn restore_smart_playlists(
    connection: &Connection,
    restored: Vec<SmartPlaylist>,
) -> Result<(), String> {
    let mut playlists = load_smart_playlists(connection)?;
    for playlist in restored {
        if let Some(existing) = playlists
            .iter_mut()
            .find(|existing| existing.id == playlist.id)
        {
            *existing = playlist;
        } else {
            playlists.push(playlist);
        }
    }
    save_smart_playlists(connection, &playlists)
}

#[cfg(test)]
mod tests {
    use super::{
        build_restore_preview, import_m3u_entries, load_playlist_file_best_effort,
        playlist_dir_for_root, restore_playlists, seal_restore_preview, serialize_m3u,
        valid_file_id, AppearancePreferences, BackupSettings, LibraryBackup, PlaylistFile,
    };
    use crate::library::tests::unique_temp_dir;
    use rusqlite::Connection;
    use std::{fs, path::Path};

    #[test]
    fn restoring_twice_preserves_conflicting_playlists_and_repeated_tracks() {
        let root = unique_temp_dir();
        let directory = playlist_dir_for_root(&root);
        fs::create_dir_all(&directory).unwrap();
        let original = || PlaylistFile {
            version: 1,
            id: "mix".to_owned(),
            name: "Existing".to_owned(),
            artwork_path: None,
            track_paths: vec!["one.flac".to_owned()],
        };
        let backup = || PlaylistFile {
            name: "Backup".to_owned(),
            track_paths: vec![
                "one.flac".to_owned(),
                "missing.ogg".to_owned(),
                "one.flac".to_owned(),
            ],
            ..original()
        };
        let mut written = Vec::new();
        for item in [original(), backup(), backup()] {
            restore_playlists(&root, &directory, vec![item], &mut written).unwrap();
        }
        assert_eq!(written.len(), 2);
        assert_eq!(
            load_playlist_file_best_effort(&root, &written[0]),
            Some(original())
        );
        let mut restored = backup();
        restored.id = "mix-restored-2".to_owned();
        assert_eq!(
            load_playlist_file_best_effort(&root, &written[1]),
            Some(restored)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn imports_relative_absolute_and_missing_entries_in_file_order() {
        let library = Path::new(if cfg!(windows) { r"C:\Music" } else { "/Music" });
        let playlist = library.join("lists").join("mix.m3u8");
        let entries = import_m3u_entries(
            library,
            &playlist,
            "#EXTM3U\r\n#EXTINF:12,Track\r\n../曲.flac\r\n../missing.ogg\r\n../曲.flac\r\nhttps://example.com/song\r\n",
        );
        assert_eq!(
            entries,
            [
                "曲.flac",
                "missing.ogg",
                "曲.flac",
                "https://example.com/song"
            ]
        );
        assert_eq!(
            serialize_m3u(entries).unwrap(),
            "#EXTM3U\n曲.flac\nmissing.ogg\n曲.flac\nhttps://example.com/song\n"
        );
    }

    #[test]
    fn guards_file_boundaries() {
        assert!(valid_file_id("音楽-2"));
        for invalid in ["", ".", "..", "../other", "a/b", r"a\b", "C:"] {
            assert!(!valid_file_id(invalid), "{invalid}");
        }
        assert!(serialize_m3u(["invalid\npath".to_owned()]).is_err());
    }

    #[test]
    fn backup_preview_lists_missing_playlist_only_tracks_once() {
        let root = unique_temp_dir();
        fs::create_dir_all(&root).unwrap();
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch("CREATE TABLE library_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE tracks (uuid TEXT PRIMARY KEY);
            CREATE TABLE track_user_state (track_uuid TEXT PRIMARY KEY, is_favorite INTEGER NOT NULL, rating INTEGER);").unwrap();
        let backup = LibraryBackup {
            version: 1,
            playlists: vec![PlaylistFile {
                version: 1,
                id: "mix".to_owned(),
                name: "Mix".to_owned(),
                artwork_path: None,
                track_paths: vec!["old/song.flac".to_owned(), "old/song.flac".to_owned()],
            }],
            smart_playlists: Vec::new(),
            track_states: Vec::new(),
            settings: BackupSettings {
                sidebar_collapsed: false,
                automatic_library_updates: false,
                appearance: AppearancePreferences::default(),
            },
        };
        let preview =
            build_restore_preview(&backup, "hash".to_owned(), &root, &connection).unwrap();
        assert_eq!(preview.missing.len(), 1);
        assert_eq!(preview.missing[0].id, "old/song.flac");
        let fingerprint = seal_restore_preview(preview).unwrap().fingerprint;
        connection
            .execute("INSERT INTO tracks (uuid) VALUES ('old/song.flac')", [])
            .unwrap();
        let changed = seal_restore_preview(
            build_restore_preview(&backup, "hash".to_owned(), &root, &connection).unwrap(),
        )
        .unwrap();
        assert_ne!(changed.fingerprint, fingerprint);
        fs::remove_dir_all(root).unwrap();
    }
}
