use crate::{
    atomic_file,
    library::{
        current_library_root, open_database, open_database_for_read,
        playlist::{load_playlist_file_best_effort, lock_playlist_mutations, write_playlist_file},
        playlist_dir_for_root, playlist_track_path, required_app_database_path, to_error_string,
        unix_timestamp_millis, PlaylistFile, PLAYLIST_EXTENSION,
    },
};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Component, Path, PathBuf},
};
use tauri::AppHandle;
use unicode_normalization::UnicodeNormalization;

use super::lock_file_updates;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelinkCandidate {
    id: String,
    file_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MissingTrack {
    old_id: String,
    playlist_count: usize,
    favorite: bool,
    rating: Option<i64>,
    candidates: Vec<RelinkCandidate>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelinkMapping {
    old_id: String,
    replacement_id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchRelinkResult {
    playlist_entries: usize,
    transferred_states: usize,
}

pub(super) fn missing_id(root: &Path, path: &str) -> Option<String> {
    let normalized = path.replace('\\', "/");
    let path = Path::new(&normalized);
    let relative = if path.is_absolute() {
        path.strip_prefix(root).ok()?
    } else {
        path
    };
    if !relative
        .components()
        .all(|component| matches!(component, Component::Normal(_)))
    {
        return None;
    }
    Some(
        relative
            .to_string_lossy()
            .replace('\\', "/")
            .nfc()
            .collect(),
    )
}

fn read_playlists(root: &Path) -> Result<Vec<(PathBuf, PlaylistFile)>, String> {
    let directory = playlist_dir_for_root(root);
    if !directory.is_dir() {
        return Ok(Vec::new());
    }
    let mut playlists = Vec::new();
    for entry in fs::read_dir(directory).map_err(to_error_string)? {
        let path = entry.map_err(to_error_string)?.path();
        if !path
            .extension()
            .and_then(|extension| extension.to_str())
            .is_some_and(|extension| extension.eq_ignore_ascii_case(PLAYLIST_EXTENSION))
        {
            continue;
        }
        if let Some(playlist) = load_playlist_file_best_effort(root, &path) {
            playlists.push((path, playlist));
        }
    }
    Ok(playlists)
}

fn current_tracks(connection: &Connection) -> Result<HashMap<String, String>, String> {
    let mut query = connection
        .prepare("SELECT uuid, file_path FROM tracks")
        .map_err(to_error_string)?;
    let rows = query
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(to_error_string)?;
    rows.collect::<Result<_, _>>().map_err(to_error_string)
}

fn old_states(connection: &Connection) -> Result<HashMap<String, (bool, Option<i64>)>, String> {
    let mut query = connection
        .prepare("SELECT track_uuid, is_favorite, rating FROM track_user_state")
        .map_err(to_error_string)?;
    let rows = query
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                (row.get::<_, bool>(1)?, row.get::<_, Option<i64>>(2)?),
            ))
        })
        .map_err(to_error_string)?;
    rows.collect::<Result<_, _>>().map_err(to_error_string)
}

fn candidate_ids(old_id: &str, tracks: &HashMap<String, String>) -> Vec<RelinkCandidate> {
    let old_name = Path::new(old_id)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let old_stem = Path::new(old_id)
        .file_stem()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    let mut candidates = tracks
        .iter()
        .filter_map(|(id, path)| {
            let candidate = Path::new(id);
            let name = candidate.file_name()?.to_str()?;
            let stem = candidate.file_stem()?.to_str()?;
            let rank = if name.eq_ignore_ascii_case(old_name) {
                0
            } else if stem.eq_ignore_ascii_case(old_stem) {
                1
            } else {
                return None;
            };
            Some((
                rank,
                RelinkCandidate {
                    id: id.clone(),
                    file_path: path.clone(),
                },
            ))
        })
        .collect::<Vec<_>>();
    candidates.sort_by(|left, right| {
        left.0
            .cmp(&right.0)
            .then_with(|| left.1.id.cmp(&right.1.id))
    });
    candidates
        .into_iter()
        .take(30)
        .map(|(_, candidate)| candidate)
        .collect()
}

pub(crate) fn preview(app: &AppHandle) -> Result<Vec<MissingTrack>, String> {
    let _file_guard = lock_file_updates()?;
    let _playlist_guard = lock_playlist_mutations()?;
    let root = current_library_root(app)?;
    let connection = open_database_for_read(&required_app_database_path(app)?)?;
    let tracks = current_tracks(&connection)?;
    let states = old_states(&connection)?;
    let mut counts = HashMap::<String, usize>::new();
    for (_, playlist) in read_playlists(&root)? {
        for path in playlist.track_paths {
            if let Some(id) = missing_id(&root, &path) {
                if !tracks.contains_key(&id) {
                    *counts.entry(id).or_default() += 1;
                }
            }
        }
    }
    for id in states.keys() {
        if !tracks.contains_key(id) {
            counts.entry(id.clone()).or_default();
        }
    }
    let mut result = counts
        .into_iter()
        .map(|(old_id, playlist_count)| {
            let (favorite, rating) = states.get(&old_id).copied().unwrap_or((false, None));
            MissingTrack {
                candidates: candidate_ids(&old_id, &tracks),
                old_id,
                playlist_count,
                favorite,
                rating,
            }
        })
        .collect::<Vec<_>>();
    result.sort_by(|left, right| left.old_id.cmp(&right.old_id));
    Ok(result)
}

fn validate_mappings(
    mappings: &[RelinkMapping],
    tracks: &HashMap<String, String>,
) -> Result<HashMap<String, String>, String> {
    let mut replacements = HashMap::new();
    let mut targets = HashSet::new();
    for mapping in mappings {
        if mapping.old_id.is_empty()
            || tracks.contains_key(&mapping.old_id)
            || !targets.insert(&mapping.replacement_id)
            || replacements
                .insert(mapping.old_id.clone(), mapping.replacement_id.clone())
                .is_some()
            || !tracks
                .get(&mapping.replacement_id)
                .is_some_and(|path| Path::new(path).is_file())
        {
            return Err("libraryExtra.relinkChanged".to_owned());
        }
    }
    Ok(replacements)
}

pub(crate) fn apply(
    app: &AppHandle,
    mappings: Vec<RelinkMapping>,
) -> Result<BatchRelinkResult, String> {
    if mappings.is_empty() {
        return Err("libraryExtra.relinkChanged".to_owned());
    }
    let _file_guard = lock_file_updates()?;
    let _playlist_guard = lock_playlist_mutations()?;
    let root = current_library_root(app)?;
    let mut connection = open_database(&required_app_database_path(app)?)?;
    let tracks = current_tracks(&connection)?;
    let replacements = validate_mappings(&mappings, &tracks)?;
    let states = old_states(&connection)?;
    let playlists = read_playlists(&root)?;
    let available = playlists
        .iter()
        .flat_map(|(_, playlist)| playlist.track_paths.iter())
        .filter_map(|path| missing_id(&root, path))
        .collect::<HashSet<_>>();
    if replacements
        .keys()
        .any(|id| !available.contains(id) && !states.contains_key(id))
    {
        return Err("libraryExtra.relinkChanged".to_owned());
    }
    let mut changes = Vec::new();
    let mut entry_count = 0;
    for (path, mut playlist) in playlists {
        let mut changed = false;
        for entry in &mut playlist.track_paths {
            if let Some(old_id) = missing_id(&root, entry) {
                if let Some(replacement_id) = replacements.get(&old_id) {
                    *entry = playlist_track_path(&root, &tracks[replacement_id]);
                    entry_count += 1;
                    changed = true;
                }
            }
        }
        if changed {
            changes.push((
                path.clone(),
                fs::read(&path).map_err(to_error_string)?,
                playlist,
            ));
        }
    }
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(to_error_string)?;
    let mut written = Vec::new();
    let result = (|| -> Result<usize, String> {
        for (path, _, playlist) in &changes {
            write_playlist_file(path, playlist)?;
            written.push(path.clone());
        }
        let now = unix_timestamp_millis()?.to_string();
        let mut transferred = 0;
        for (old_id, replacement_id) in &replacements {
            if let Some((favorite, rating)) = states.get(old_id) {
                let (existing_favorite, existing_rating) =
                    states.get(replacement_id).copied().unwrap_or((false, None));
                transaction.execute("INSERT INTO track_user_state (track_uuid, is_favorite, rating, updated_at) VALUES (?1, ?2, ?3, ?4)
                    ON CONFLICT(track_uuid) DO UPDATE SET is_favorite=excluded.is_favorite, rating=excluded.rating, updated_at=excluded.updated_at",
                    params![replacement_id, *favorite || existing_favorite, rating.or(existing_rating), now]).map_err(to_error_string)?;
                transaction
                    .execute("DELETE FROM track_user_state WHERE track_uuid=?1", [old_id])
                    .map_err(to_error_string)?;
                transferred += 1;
            }
        }
        transaction.commit().map_err(to_error_string)?;
        Ok(transferred)
    })();
    if result.is_err() {
        for (path, original, _) in &changes {
            if written.contains(path) {
                if let Err(error) = atomic_file::write(path, original) {
                    log::error!(
                        "Could not roll back relinked playlist {}: {error}",
                        path.display()
                    );
                }
            }
        }
    }
    let transferred_states = result?;
    crate::search_index::schedule_refresh(app, true);
    Ok(BatchRelinkResult {
        playlist_entries: entry_count,
        transferred_states,
    })
}

#[cfg(test)]
mod tests {
    use super::{candidate_ids, missing_id, read_playlists, validate_mappings, RelinkMapping};
    use crate::library::{playlist_dir_for_root, tests::unique_temp_dir, PLAYLIST_EXTENSION};
    use std::{collections::HashMap, fs, path::Path};

    #[test]
    fn candidates_keep_ambiguous_same_names_for_explicit_choice() {
        let tracks = HashMap::from([
            ("new/a.flac".to_owned(), "/music/new/a.flac".to_owned()),
            ("other/a.flac".to_owned(), "/music/other/a.flac".to_owned()),
        ]);
        assert_eq!(candidate_ids("old/a.flac", &tracks).len(), 2);
        assert_eq!(
            missing_id(Path::new("/music"), "old/a.flac"),
            Some("old/a.flac".to_owned())
        );
        assert_eq!(missing_id(Path::new("/music"), "../a.flac"), None);
    }

    #[test]
    fn rejects_duplicate_destinations() {
        let tracks = HashMap::from([("new/a.flac".to_owned(), "/music/new/a.flac".to_owned())]);
        let mappings = vec![
            RelinkMapping {
                old_id: "old/a.flac".to_owned(),
                replacement_id: "new/a.flac".to_owned(),
            },
            RelinkMapping {
                old_id: "other/a.flac".to_owned(),
                replacement_id: "new/a.flac".to_owned(),
            },
        ];
        assert!(validate_mappings(&mappings, &tracks).is_err());
    }

    #[test]
    fn batch_relink_does_not_offer_external_playlists_for_mutation() {
        let root = unique_temp_dir();
        let directory = playlist_dir_for_root(&root);
        fs::create_dir_all(&directory).unwrap();
        fs::write(directory.join("external.m3u"), "#EXTM3U\nold/a.flac\n").unwrap();
        fs::write(
            directory.join("external.pls"),
            "[playlist]\nFile1=old/a.flac\n",
        )
        .unwrap();
        fs::write(directory.join(format!("local.{PLAYLIST_EXTENSION}")),
            r#"{"version":1,"id":"local","name":"Local","artworkPath":null,"trackPaths":["old/a.flac"]}"#).unwrap();
        let playlists = read_playlists(&root).unwrap();
        assert_eq!(playlists.len(), 1);
        assert_eq!(playlists[0].1.id, "local");
        fs::remove_dir_all(root).unwrap();
    }
}
