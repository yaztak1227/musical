mod batch_relink;
pub(crate) mod commands;
pub(crate) mod listening_history;
mod transfers;
mod watcher;

pub(crate) use batch_relink::{
    apply as apply_batch_relink, preview as preview_batch_relink, RelinkMapping,
};
pub(crate) use transfers::{
    export_m3u, import_m3u, preview_restore_backup, relink, restore_backup, save_backup,
};
pub(crate) use watcher::start_watcher;

use crate::app_settings;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Mutex, MutexGuard},
};
use tauri::AppHandle;

use super::{
    current_library_root, load_track_file_path_from_connection, open_database,
    open_database_for_read, required_app_database_path, scan_folder_with_progress,
    tag_updates::{
        apply_bulk_tag_patch, projected_bulk_tag_values, read_bulk_tag_values, undo_bulk_tag_patch,
    },
    to_error_string, unix_timestamp_millis, PendingTrack, TagWriteFailure,
};
use listening_history::{load_history, HistorySnapshot};

static FILE_UPDATE_LOCK: Mutex<()> = Mutex::new(());
const SMART_PLAYLISTS_KEY: &str = "smart_playlists";

pub(super) fn lock_file_updates() -> Result<MutexGuard<'static, ()>, String> {
    FILE_UPDATE_LOCK.lock().map_err(to_error_string)
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SmartPlaylist {
    pub id: String,
    pub name: String,
    pub rules: SmartRules,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub(crate) struct SmartRules {
    artist: String,
    genre: String,
    decade: Option<i64>,
    favorites_only: bool,
    minimum_rating: Option<i64>,
    added_within_days: Option<i64>,
    min_bpm: Option<i64>,
    max_bpm: Option<i64>,
    min_energy: Option<f64>,
    max_energy: Option<f64>,
    playback_status: PlaybackStatus,
    analysis_status: AnalysisStatus,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum PlaybackStatus {
    #[default]
    Any,
    Unplayed,
    NotWithin30Days,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum AnalysisStatus {
    #[default]
    Any,
    Analyzed,
    Unanalyzed,
}

impl SmartPlaylist {
    fn validate(&self) -> Result<(), String> {
        if self.name.trim().is_empty()
            || self.name.chars().count() > 200
            || self.rules.artist.chars().count() > 1000
            || self.rules.genre.chars().count() > 1000
            || self
                .rules
                .minimum_rating
                .is_some_and(|rating| !(1..=5).contains(&rating))
            || self
                .rules
                .decade
                .is_some_and(|decade| !(0..=9990).contains(&decade) || decade % 10 != 0)
            || self
                .rules
                .added_within_days
                .is_some_and(|days| !(1..=365).contains(&days))
            || self
                .rules
                .min_bpm
                .is_some_and(|bpm| !(40..=240).contains(&bpm))
            || self
                .rules
                .max_bpm
                .is_some_and(|bpm| !(40..=240).contains(&bpm))
            || self
                .rules
                .min_bpm
                .zip(self.rules.max_bpm)
                .is_some_and(|(min, max)| min > max)
            || self
                .rules
                .min_energy
                .is_some_and(|energy| !energy.is_finite() || !(0.0..=1.0).contains(&energy))
            || self
                .rules
                .max_energy
                .is_some_and(|energy| !energy.is_finite() || !(0.0..=1.0).contains(&energy))
            || self
                .rules
                .min_energy
                .zip(self.rules.max_energy)
                .is_some_and(|(min, max)| min > max)
        {
            return Err("libraryExtra.invalidRules".to_owned());
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrackCatalogEntry {
    added_at: Option<i64>,
    year: Option<i64>,
    genre: Option<String>,
    missing_core_tags: Option<bool>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ManagementSnapshot {
    auto_update: bool,
    smart_playlists: Vec<SmartPlaylist>,
    catalog: HashMap<String, TrackCatalogEntry>,
    sidecar_lyrics: Vec<String>,
    history: HistorySnapshot,
}

pub(super) fn prepare_catalog(connection: &Connection) -> Result<(), String> {
    // Old databases have no reliable import date. Preserve their existing
    // identities and report an unknown date until a genuinely new import.
    connection
        .execute_batch(
            "CREATE TABLE IF NOT EXISTS track_catalog (
            uuid TEXT PRIMARY KEY,
            added_at INTEGER,
            year INTEGER,
            genre TEXT,
            missing_core_tags INTEGER
        );
        INSERT OR IGNORE INTO track_catalog (uuid)
            SELECT uuid FROM tracks;",
        )
        .map_err(to_error_string)
}

pub(super) fn save_track_catalog_entry(
    connection: &Connection,
    track: &PendingTrack,
    scanned_at: i64,
) -> Result<(), String> {
    connection
        .execute(
            "INSERT INTO track_catalog (uuid, added_at, year, genre, missing_core_tags)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(uuid) DO UPDATE SET year = excluded.year, genre = excluded.genre,
                                        missing_core_tags = excluded.missing_core_tags",
            params![
                track.uuid,
                scanned_at,
                track.year,
                track.genre,
                track.missing_core_tags
            ],
        )
        .map_err(to_error_string)?;
    Ok(())
}

fn load_catalog(connection: &Connection) -> Result<HashMap<String, TrackCatalogEntry>, String> {
    if !has_catalog(connection)? {
        return Ok(HashMap::new());
    }
    let mut query = connection
        .prepare("SELECT uuid, added_at, year, genre, missing_core_tags FROM track_catalog")
        .map_err(to_error_string)?;
    let rows = query
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                TrackCatalogEntry {
                    added_at: row.get(1)?,
                    year: row.get(2)?,
                    genre: row.get(3)?,
                    missing_core_tags: row.get(4)?,
                },
            ))
        })
        .map_err(to_error_string)?;
    rows.collect::<Result<_, _>>().map_err(to_error_string)
}

pub(super) fn has_catalog(connection: &Connection) -> Result<bool, String> {
    connection.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'track_catalog')",
        [],
        |row| row.get::<_, bool>(0),
    ).map_err(to_error_string)
}

pub(crate) fn snapshot(app: &AppHandle) -> Result<ManagementSnapshot, String> {
    let auto_update = app_settings::load(app)?.automatic_library_updates;
    let Some(db_path) = super::app_database_path(app)? else {
        return Ok(ManagementSnapshot {
            auto_update,
            ..Default::default()
        });
    };
    let connection = open_database_for_read(&db_path)?;
    Ok(ManagementSnapshot {
        auto_update,
        smart_playlists: load_smart_playlists(&connection)?,
        catalog: load_catalog(&connection)?,
        sidecar_lyrics: find_sidecar_lyrics(&connection)?,
        history: load_history(&connection)?,
    })
}

fn find_sidecar_lyrics(connection: &Connection) -> Result<Vec<String>, String> {
    // New scans already put the sidecar text in tracks.lyrics. Avoid probing
    // every instrumental track on every update to playback history.
    if connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM library_settings WHERE key = 'lrc_versions')",
            [],
            |row| row.get::<_, bool>(0),
        )
        .map_err(to_error_string)?
    {
        return Ok(Vec::new());
    }
    let mut query = connection
        .prepare("SELECT uuid, file_path FROM tracks WHERE lyrics IS NULL OR TRIM(lyrics) = ''")
        .map_err(to_error_string)?;
    let mut rows = query.query([]).map_err(to_error_string)?;
    let mut ids = Vec::new();
    while let Some(row) = rows.next().map_err(to_error_string)? {
        let path: String = row.get(1).map_err(to_error_string)?;
        if crate::discovery::read_sidecar(Path::new(&path))
            .and_then(|text| super::sidecar::searchable_text(&text))
            .is_some()
        {
            ids.push(row.get(0).map_err(to_error_string)?);
        }
    }
    Ok(ids)
}

pub(crate) fn set_auto_update(app: &AppHandle, enabled: bool) -> Result<(), String> {
    app_settings::update(app, |settings| settings.automatic_library_updates = enabled)?;
    Ok(())
}

fn load_smart_playlists(connection: &Connection) -> Result<Vec<SmartPlaylist>, String> {
    let json: Option<String> = connection
        .query_row(
            "SELECT value FROM library_settings WHERE key = ?1",
            [SMART_PLAYLISTS_KEY],
            |row| row.get(0),
        )
        .optional()
        .map_err(to_error_string)?;
    json.map(|value| serde_json::from_str(&value).map_err(to_error_string))
        .transpose()
        .map(Option::unwrap_or_default)
}

fn save_smart_playlists(
    connection: &Connection,
    playlists: &[SmartPlaylist],
) -> Result<(), String> {
    let encoded = serde_json::to_string(playlists).map_err(to_error_string)?;
    connection
        .execute(
            "INSERT INTO library_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![SMART_PLAYLISTS_KEY, encoded],
        )
        .map_err(to_error_string)?;
    Ok(())
}

pub(crate) fn update_smart_playlist(
    app: &AppHandle,
    mut playlist: SmartPlaylist,
) -> Result<Vec<SmartPlaylist>, String> {
    playlist.validate()?;
    playlist.name = playlist.name.trim().to_owned();
    let mut connection = open_database(&required_app_database_path(app)?)?;
    let transaction = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(to_error_string)?;
    let mut playlists = load_smart_playlists(&transaction)?;
    if playlist.id.is_empty() {
        let base_id = format!("smart-{}", unix_timestamp_millis()?);
        playlist.id = base_id.clone();
        let mut suffix = 2;
        while playlists.iter().any(|entry| entry.id == playlist.id) {
            playlist.id = format!("{base_id}-{suffix}");
            suffix += 1;
        }
        playlists.push(playlist);
    } else {
        let existing = playlists
            .iter_mut()
            .find(|entry| entry.id == playlist.id)
            .ok_or_else(|| "libraryExtra.smartMissing".to_owned())?;
        *existing = playlist;
    }
    save_smart_playlists(&transaction, &playlists)?;
    transaction.commit().map_err(to_error_string)?;
    Ok(playlists)
}

pub(crate) fn delete_smart_playlist(
    app: &AppHandle,
    id: &str,
) -> Result<Vec<SmartPlaylist>, String> {
    let mut connection = open_database(&required_app_database_path(app)?)?;
    let transaction = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(to_error_string)?;
    let mut playlists = load_smart_playlists(&transaction)?;
    playlists.retain(|playlist| playlist.id != id);
    save_smart_playlists(&transaction, &playlists)?;
    transaction.commit().map_err(to_error_string)?;
    Ok(playlists)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkTagPatch {
    pub artist: Option<String>,
    pub album_title: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i64>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkTagValues {
    pub artist: Option<String>,
    pub album_title: Option<String>,
    pub genre: Option<String>,
    pub recording_date: Option<String>,
    pub year_text: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkTagPreviewRow {
    id: String,
    file_path: String,
    before: BulkTagValues,
    after: BulkTagValues,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkTagPreview {
    rows: Vec<BulkTagPreviewRow>,
    failed_files: Vec<TagWriteFailure>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BulkTagResult {
    updated_files: usize,
    failed_files: Vec<TagWriteFailure>,
    undo_files: Vec<BulkTagPreviewRow>,
}

fn validate_bulk_patch(ids: &[String], patch: &BulkTagPatch) -> Result<(), String> {
    if ids.is_empty()
        || [
            patch.artist.as_deref(),
            patch.album_title.as_deref(),
            patch.genre.as_deref(),
        ]
        .into_iter()
        .flatten()
        .any(|text| text.trim().is_empty())
        || patch.year.is_some_and(|year| !(1..=9999).contains(&year))
        || (patch.artist.is_none()
            && patch.album_title.is_none()
            && patch.genre.is_none()
            && patch.year.is_none())
    {
        return Err("libraryExtra.invalidTags".to_owned());
    }
    Ok(())
}

pub(crate) fn preview_bulk_tags(
    app: &AppHandle,
    ids: Vec<String>,
    patch: BulkTagPatch,
) -> Result<BulkTagPreview, String> {
    validate_bulk_patch(&ids, &patch)?;
    let _guard = lock_file_updates()?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let mut preview = BulkTagPreview {
        rows: Vec::new(),
        failed_files: Vec::new(),
    };
    let mut seen = HashSet::new();
    for id in ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let result = load_track_file_path_from_connection(&connection, &id).and_then(|file_path| {
            read_bulk_tag_values(&file_path).map(|before| (file_path, before))
        });
        match result {
            Ok((file_path, before)) => preview.rows.push(BulkTagPreviewRow {
                id,
                file_path,
                after: projected_bulk_tag_values(before.clone(), &patch),
                before,
            }),
            Err(reason) => preview.failed_files.push(TagWriteFailure {
                file_path: id,
                reason,
            }),
        }
    }
    Ok(preview)
}

pub(crate) fn bulk_edit_tags(
    app: &AppHandle,
    ids: Vec<String>,
    patch: BulkTagPatch,
    expected: Vec<BulkTagPreviewRow>,
) -> Result<BulkTagResult, String> {
    validate_bulk_patch(&ids, &patch)?;

    let _guard = lock_file_updates()?;
    let root = current_library_root(app)?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let mut seen = HashSet::new();
    let mut result = BulkTagResult {
        updated_files: 0,
        failed_files: Vec::new(),
        undo_files: Vec::new(),
    };
    let expected = expected
        .into_iter()
        .map(|row| (row.id.clone(), row))
        .collect::<HashMap<_, _>>();
    for id in ids {
        if !seen.insert(id.clone()) {
            continue;
        }
        let path = match load_track_file_path_from_connection(&connection, &id) {
            Ok(path) => path,
            Err(reason) => {
                result.failed_files.push(TagWriteFailure {
                    file_path: id,
                    reason,
                });
                continue;
            }
        };
        let before = match read_bulk_tag_values(&path) {
            Ok(values) => values,
            Err(reason) => {
                result.failed_files.push(TagWriteFailure {
                    file_path: path,
                    reason,
                });
                continue;
            }
        };
        if !expected.get(&id).is_some_and(|row| {
            row.file_path == path
                && row.before == before
                && row.after == projected_bulk_tag_values(before.clone(), &patch)
        }) {
            result.failed_files.push(TagWriteFailure {
                file_path: path,
                reason: "libraryExtra.tagsChanged".to_owned(),
            });
            continue;
        }
        match apply_bulk_tag_patch(&path, &patch) {
            Ok(()) => {
                result.updated_files += 1;
                let after = read_bulk_tag_values(&path)
                    .unwrap_or_else(|_| projected_bulk_tag_values(before.clone(), &patch));
                result.undo_files.push(BulkTagPreviewRow {
                    id,
                    file_path: path,
                    before,
                    after,
                });
            }
            Err(reason) => result.failed_files.push(TagWriteFailure {
                file_path: path,
                reason,
            }),
        }
    }
    drop(connection);
    if result.updated_files > 0 {
        if let Err(reason) = scan_folder_with_progress(app, &root.to_string_lossy(), false) {
            result.failed_files.push(TagWriteFailure {
                file_path: String::new(),
                reason,
            });
        }
    }
    Ok(result)
}

pub(crate) fn undo_bulk_tags(
    app: &AppHandle,
    rows: Vec<BulkTagPreviewRow>,
) -> Result<BulkTagResult, String> {
    let _guard = lock_file_updates()?;
    let root = current_library_root(app)?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let mut result = BulkTagResult {
        updated_files: 0,
        failed_files: Vec::new(),
        undo_files: Vec::new(),
    };
    let mut seen = HashSet::new();
    for row in rows {
        if !seen.insert(row.id.clone()) {
            continue;
        }
        let operation =
            load_track_file_path_from_connection(&connection, &row.id).and_then(|path| {
                if path != row.file_path {
                    return Err("libraryExtra.tagsChanged".to_owned());
                }
                undo_bulk_tag_patch(&path, &row.before, &row.after)
            });
        match operation {
            Ok(()) => result.updated_files += 1,
            Err(reason) => {
                result.failed_files.push(TagWriteFailure {
                    file_path: row.file_path.clone(),
                    reason,
                });
                result.undo_files.push(row);
            }
        }
    }
    drop(connection);
    if result.updated_files > 0 {
        if let Err(reason) = scan_folder_with_progress(app, &root.to_string_lossy(), false) {
            result.failed_files.push(TagWriteFailure {
                file_path: String::new(),
                reason,
            });
        }
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::{
        load_catalog, prepare_catalog, save_track_catalog_entry, PendingTrack, SmartPlaylist,
    };
    use rusqlite::Connection;

    #[test]
    fn catalog_preserves_import_date_and_updates_track_tags() {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE tracks (uuid TEXT PRIMARY KEY);
             INSERT INTO tracks (uuid) VALUES ('legacy');",
            )
            .unwrap();
        prepare_catalog(&connection).unwrap();
        assert_eq!(load_catalog(&connection).unwrap()["legacy"].added_at, None);

        let mut new_track = PendingTrack {
            uuid: "new".to_owned(),
            title: "Track".to_owned(),
            artist: "Artist".to_owned(),
            duration_seconds: 10,
            track_number: None,
            disc_number: None,
            file_path: "/music/new.wav".to_owned(),
            file_md5: String::new(),
            file_mtime: 0,
            file_size: 0,
            initial_rating: None,
            lyrics: None,
            year: Some(2025),
            genre: Some("Jazz".to_owned()),
            missing_core_tags: false,
        };
        save_track_catalog_entry(&connection, &new_track, 100).unwrap();
        new_track.genre = Some("Pop".to_owned());
        save_track_catalog_entry(&connection, &new_track, 200).unwrap();

        let entries = load_catalog(&connection).unwrap();
        assert_eq!(entries["new"].added_at, Some(100));
        assert_eq!(entries["new"].genre.as_deref(), Some("Pop"));
    }

    #[test]
    fn smart_rules_keep_old_playlists_and_reject_invalid_sound_ranges() {
        let mut playlist: SmartPlaylist = serde_json::from_str(
            r#"{"id":"old","name":"Favorites","rules":{"favoritesOnly":true}}"#,
        )
        .unwrap();
        assert!(playlist.validate().is_ok());
        let encoded = serde_json::to_value(&playlist).unwrap();
        assert_eq!(encoded["rules"]["playbackStatus"], "any");
        assert_eq!(encoded["rules"]["analysisStatus"], "any");

        playlist.rules.min_bpm = Some(120);
        playlist.rules.max_bpm = Some(100);
        assert!(playlist.validate().is_err());
        playlist.rules.max_bpm = Some(130);
        playlist.rules.min_energy = Some(0.8);
        playlist.rules.max_energy = Some(0.4);
        assert!(playlist.validate().is_err());
    }
}
