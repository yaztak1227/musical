use rusqlite::Connection;
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::{Mutex, MutexGuard},
};
use tauri::AppHandle;

use super::{
    current_library_root, existing_artwork_path, load_album_for_update, load_snapshot,
    load_track_file_path_from_connection, load_tracks, open_database_for_read,
    playlist_dir_for_root, playlist_track_path, repair_mojibake, required_app_database_path,
    sniff_picture_extension, to_error_string, unique_playlist_id, unix_timestamp_millis,
    AddTrackToPlaylistRequest, AddTracksToPlaylistRequest, CreatePlaylistFromAlbumRequest,
    CreatePlaylistRequest, CreatePlaylistWithTracksRequest, DeletedPlaylistRecord,
    DeletePlaylistRequest, LibrarySnapshot, PlaylistArtworkUpdateRequest,
    PlaylistArtworkUpdateResult, PlaylistFile, PlaylistRecord, RemovePlaylistTrackRequest,
    RenamePlaylistRequest, ReorderPlaylistTrackRequest, RestoreDeletedPlaylistRequest,
    TrackRecord, M3U_EXTENSIONS,
    PLAYLIST_EXTENSION, PLS_EXTENSION,
};
use crate::atomic_file;

static PLAYLIST_MUTATION_LOCK: Mutex<()> = Mutex::new(());

/// The small amount of state the MCP boundary needs after a playlist is
/// created.  The regular Tauri/local HTTP APIs continue to return a full
/// [`LibrarySnapshot`]; this type is intentionally not serializable so it
/// cannot accidentally become part of that public response.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlaylistCreateMutationResult {
    pub id: String,
    pub name: String,
    pub track_count: usize,
}

/// The small amount of state the MCP boundary needs after adding a track.
/// `added` is false when the track was already present in the playlist.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PlaylistTrackAddMutationResult {
    pub playlist_id: String,
    pub track_id: String,
    pub added: bool,
    pub track_count: usize,
}

pub(super) fn lock_playlist_mutations() -> Result<MutexGuard<'static, ()>, String> {
    PLAYLIST_MUTATION_LOCK
        .lock()
        .map_err(|error| error.to_string())
}

pub fn create_playlist_from_album(
    app: &AppHandle,
    request: CreatePlaylistFromAlbumRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    create_playlist_from_album_unlocked(app, request)?;
    load_snapshot(app)
}

/// Create a playlist for the MCP boundary without rebuilding the complete
/// library snapshot.  The existing local HTTP/Tauri API keeps using
/// [`create_playlist_from_album`] and therefore keeps its response contract.
pub fn create_playlist_from_album_for_mcp(
    app: &AppHandle,
    request: CreatePlaylistFromAlbumRequest,
) -> Result<PlaylistCreateMutationResult, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    create_playlist_from_album_unlocked(app, request)
}

fn create_playlist_from_album_unlocked(
    app: &AppHandle,
    request: CreatePlaylistFromAlbumRequest,
) -> Result<PlaylistCreateMutationResult, String> {
    let playlist_name = request.name.trim();
    if playlist_name.is_empty() {
        return Err("library.error.emptyPlaylistName".to_owned());
    }

    let library_root = current_library_root(app)?;
    let database_path = required_app_database_path(app)?;
    let connection = open_database_for_read(&database_path)?;
    let album = load_album_for_update(&connection, request.album_id.clone())?;
    let tracks = load_tracks(&connection, &album.group_key)?;
    if tracks.is_empty() {
        return Err(format!(
            "library.error.albumHasNoTracks\t{}",
            request.album_id
        ));
    }

    let playlist_dir = playlist_dir_for_root(&library_root);
    fs::create_dir_all(&playlist_dir).map_err(to_error_string)?;
    let playlist_id = unique_playlist_id(playlist_name, &playlist_dir);
    let file_path = playlist_dir.join(format!("{playlist_id}.{PLAYLIST_EXTENSION}"));
    let track_paths = tracks
        .iter()
        .map(|track| playlist_track_path(&library_root, &track.file_path))
        .collect();
    let playlist_file = PlaylistFile {
        version: 1,
        id: playlist_id.clone(),
        name: playlist_name.to_owned(),
        artwork_path: None,
        track_paths,
    };
    write_playlist_file(&file_path, &playlist_file)?;

    Ok(PlaylistCreateMutationResult {
        id: playlist_id,
        name: playlist_name.to_owned(),
        track_count: tracks.len(),
    })
}

pub fn create_playlist(
    app: &AppHandle,
    request: CreatePlaylistRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    create_playlist_unlocked(app, request)?;
    load_snapshot(app)
}

/// Create an empty playlist for MCP without rebuilding the complete library
/// snapshot.  The existing local HTTP/Tauri API keeps using
/// [`create_playlist`] and therefore keeps its response contract.
pub fn create_playlist_for_mcp(
    app: &AppHandle,
    request: CreatePlaylistRequest,
) -> Result<PlaylistCreateMutationResult, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    create_playlist_unlocked(app, request)
}

fn create_playlist_unlocked(
    app: &AppHandle,
    request: CreatePlaylistRequest,
) -> Result<PlaylistCreateMutationResult, String> {
    let playlist_name = request.name.trim();
    if playlist_name.is_empty() {
        return Err("library.error.emptyPlaylistName".to_owned());
    }

    let library_root = current_library_root(app)?;
    let playlist_dir = playlist_dir_for_root(&library_root);
    fs::create_dir_all(&playlist_dir).map_err(to_error_string)?;
    let playlist_id = unique_generated_playlist_id(&playlist_dir)?;
    let file_path = playlist_dir.join(format!("{playlist_id}.{PLAYLIST_EXTENSION}"));
    let playlist_file = PlaylistFile {
        version: 1,
        id: playlist_id.clone(),
        name: playlist_name.to_owned(),
        artwork_path: None,
        track_paths: Vec::new(),
    };
    write_playlist_file(&file_path, &playlist_file)?;

    Ok(PlaylistCreateMutationResult {
        id: playlist_id,
        name: playlist_name.to_owned(),
        track_count: 0,
    })
}

/// Save a queue or a discovery preview in one write. These sources are ordered
/// sequences, so duplicate track IDs must remain duplicate playlist entries.
pub fn create_playlist_with_tracks(
    app: &AppHandle,
    request: CreatePlaylistWithTracksRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let name = request.name.trim();
    if name.is_empty() {
        return Err("library.error.emptyPlaylistName".to_owned());
    }
    let library_root = current_library_root(app)?;
    let database_path = required_app_database_path(app)?;
    let connection = open_database_for_read(&database_path)?;
    let track_paths = request.track_ids.iter()
        .map(|id| load_track_file_path_from_connection(&connection, id)
            .map(|path| playlist_track_path(&library_root, &path)))
        .collect::<Result<Vec<_>, _>>()?;
    let playlist_dir = playlist_dir_for_root(&library_root);
    fs::create_dir_all(&playlist_dir).map_err(to_error_string)?;
    let playlist_id = unique_generated_playlist_id(&playlist_dir)?;
    let file_path = playlist_dir.join(format!("{playlist_id}.{PLAYLIST_EXTENSION}"));
    write_playlist_file(&file_path, &PlaylistFile {
        version: 1,
        id: playlist_id,
        name: name.to_owned(),
        artwork_path: None,
        track_paths,
    })?;
    load_snapshot(app)
}

pub fn add_track_to_playlist(
    app: &AppHandle,
    request: AddTrackToPlaylistRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    add_track_to_playlist_unlocked(app, request)?;
    load_snapshot(app)
}

/// Add a track for MCP without rebuilding the complete library snapshot.  The
/// existing local HTTP/Tauri API keeps using [`add_track_to_playlist`] and
/// therefore keeps its response contract.
pub fn add_track_to_playlist_for_mcp(
    app: &AppHandle,
    request: AddTrackToPlaylistRequest,
) -> Result<PlaylistTrackAddMutationResult, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    add_track_to_playlist_unlocked(app, request)
}

fn add_track_to_playlist_unlocked(
    app: &AppHandle,
    request: AddTrackToPlaylistRequest,
) -> Result<PlaylistTrackAddMutationResult, String> {
    let library_root = current_library_root(app)?;
    let database_path = required_app_database_path(app)?;
    let connection = open_database_for_read(&database_path)?;
    let file_path = load_track_file_path_from_connection(&connection, &request.track_id)?;
    let (playlist_path, mut playlist_file) =
        editable_playlist_file_for_id(&library_root, &request.playlist_id)?;
    let track_path = playlist_track_path(&library_root, &file_path);

    let added = if !playlist_file
        .track_paths
        .iter()
        .any(|existing_path| existing_path.replace('\\', "/") == track_path)
    {
        playlist_file.track_paths.push(track_path);
        write_playlist_file(&playlist_path, &playlist_file)?;
        true
    } else {
        false
    };

    Ok(PlaylistTrackAddMutationResult {
        playlist_id: playlist_file.id,
        track_id: request.track_id,
        added,
        track_count: playlist_file.track_paths.len(),
    })
}

pub fn add_tracks_to_playlist(
    app: &AppHandle,
    request: AddTracksToPlaylistRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let library_root = current_library_root(app)?;
    let database_path = required_app_database_path(app)?;
    let connection = open_database_for_read(&database_path)?;
    let (playlist_path, mut playlist_file) =
        editable_playlist_file_for_id(&library_root, &request.playlist_id)?;
    let mut changed = false;

    for track_id in request.track_ids {
        let file_path = load_track_file_path_from_connection(&connection, &track_id)?;
        let track_path = playlist_track_path(&library_root, &file_path);
        if playlist_file
            .track_paths
            .iter()
            .any(|existing_path| existing_path.replace('\\', "/") == track_path)
        {
            continue;
        }

        playlist_file.track_paths.push(track_path);
        changed = true;
    }

    if changed {
        write_playlist_file(&playlist_path, &playlist_file)?;
    }

    load_snapshot(app)
}

pub fn rename_playlist(
    app: &AppHandle,
    request: RenamePlaylistRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let playlist_name = request.name.trim();
    if playlist_name.is_empty() {
        return Err("library.error.emptyPlaylistName".to_owned());
    }

    let library_root = current_library_root(app)?;
    let (playlist_path, mut playlist_file) =
        editable_playlist_file_for_id(&library_root, &request.playlist_id)?;
    playlist_file.name = playlist_name.to_owned();
    write_playlist_file(&playlist_path, &playlist_file)?;

    load_snapshot(app)
}

pub fn delete_playlist(
    app: &AppHandle,
    request: DeletePlaylistRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    delete_playlist_unlocked(app, request)?;
    load_snapshot(app)
}

/// Delete a playlist for MCP without rebuilding the complete library
/// snapshot.  The existing local HTTP/Tauri API keeps using
/// [`delete_playlist`] and therefore keeps its response contract.
pub fn delete_playlist_for_mcp(
    app: &AppHandle,
    request: DeletePlaylistRequest,
) -> Result<String, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    delete_playlist_unlocked(app, request)
}

fn delete_playlist_unlocked(
    app: &AppHandle,
    request: DeletePlaylistRequest,
) -> Result<String, String> {
    let library_root = current_library_root(app)?;
    let playlist_path = playlist_file_path_for_id(&library_root, &request.playlist_id)?;
    archive_playlist_file(&playlist_path)?;
    Ok(request.playlist_id)
}

const PLAYLIST_ARTWORK_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff"];
const DELETED_PLAYLISTS_DIR: &str = ".deleted-playlists";

fn playlist_files_with_artwork(playlist_path: &Path) -> Vec<PathBuf> {
    let playlist_stem = playlist_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .unwrap_or_default();
    let mut paths = vec![playlist_path.to_path_buf()];
    if let Some(parent) = playlist_path.parent() {
        for extension in PLAYLIST_ARTWORK_EXTENSIONS {
            let artwork_path = parent.join(format!("{playlist_stem}.{extension}"));
            if artwork_path.is_file() {
                paths.push(artwork_path);
            }
        }
    }
    paths
}

fn move_playlist_files(paths: &[PathBuf], destination: &Path) -> Result<(), String> {
    if paths.iter().any(|path| destination.join(path.file_name().unwrap_or_default()).exists()) {
        return Err("library.error.playlistRestoreConflict".to_owned());
    }
    let mut moved = Vec::new();
    for path in paths {
        let target = destination.join(path.file_name().unwrap_or_default());
        if let Err(error) = fs::rename(path, &target) {
            for (original, archived) in moved.into_iter().rev() {
                let _ = fs::rename(archived, original);
            }
            return Err(to_error_string(error));
        }
        moved.push((path.clone(), target));
    }
    Ok(())
}

fn archive_playlist_file(playlist_path: &Path) -> Result<(), String> {
    let playlist_dir = playlist_path.parent().ok_or("invalid playlist path")?;
    let archive_root = playlist_dir.join(DELETED_PLAYLISTS_DIR);
    fs::create_dir_all(&archive_root).map_err(to_error_string)?;
    let base = format!("deleted-{}", unix_timestamp_millis()?);
    let mut archive_dir = archive_root.join(&base);
    let mut suffix = 2;
    while archive_dir.exists() {
        archive_dir = archive_root.join(format!("{base}-{suffix}"));
        suffix += 1;
    }
    fs::create_dir(&archive_dir).map_err(to_error_string)?;
    let paths = playlist_files_with_artwork(playlist_path);
    if let Err(error) = move_playlist_files(&paths, &archive_dir) {
        let _ = fs::remove_dir(&archive_dir);
        return Err(error);
    }
    Ok(())
}

fn archive_playlist_path(archive_dir: &Path) -> Option<PathBuf> {
    fs::read_dir(archive_dir).ok()?.filter_map(Result::ok)
        .map(|entry| entry.path())
        .find(|path| path.is_file() && path.extension().and_then(|ext| ext.to_str())
            .is_some_and(|ext| [PLAYLIST_EXTENSION, "m3u", "m3u8", PLS_EXTENSION]
                .iter().any(|known| ext.eq_ignore_ascii_case(known))))
}

pub fn list_deleted_playlists(app: &AppHandle) -> Result<Vec<DeletedPlaylistRecord>, String> {
    let library_root = current_library_root(app)?;
    list_deleted_playlists_for_root(&library_root)
}

fn list_deleted_playlists_for_root(library_root: &Path) -> Result<Vec<DeletedPlaylistRecord>, String> {
    let root = playlist_dir_for_root(library_root).join(DELETED_PLAYLISTS_DIR);
    if !root.is_dir() { return Ok(Vec::new()); }
    let mut deleted = Vec::new();
    for entry in fs::read_dir(&root).map_err(to_error_string)? {
        let entry = entry.map_err(to_error_string)?;
        if !entry.file_type().map_err(to_error_string)?.is_dir() { continue; }
        let Some(archive_id) = entry.file_name().to_str().map(str::to_owned) else { continue; };
        let Some(path) = archive_playlist_path(&entry.path()) else { continue; };
        let playlist = read_mplaylist_file(&path).ok();
        deleted.push(DeletedPlaylistRecord {
            archive_id,
            name: playlist.as_ref().map(|file| file.name.clone()).unwrap_or_else(||
                path.file_stem().unwrap_or_default().to_string_lossy().into_owned()),
            track_count: playlist.map(|file| file.track_paths.len()).unwrap_or(0),
        });
    }
    deleted.sort_by(|left, right| right.archive_id.cmp(&left.archive_id));
    Ok(deleted)
}

pub fn restore_deleted_playlist(
    app: &AppHandle,
    request: RestoreDeletedPlaylistRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let library_root = current_library_root(app)?;
    restore_deleted_playlist_for_root(&library_root, &request.archive_id)?;
    load_snapshot(app)
}

fn restore_deleted_playlist_for_root(library_root: &Path, archive_id: &str) -> Result<(), String> {
    if Path::new(archive_id).file_name().and_then(|name| name.to_str()) != Some(archive_id)
        || archive_id == "." || archive_id == ".." {
        return Err("library.error.playlistNotFound".to_owned());
    }
    let playlist_dir = playlist_dir_for_root(library_root);
    let archive_dir = playlist_dir.join(DELETED_PLAYLISTS_DIR).join(archive_id);
    let playlist_path = archive_playlist_path(&archive_dir)
        .ok_or("library.error.playlistNotFound")?;
    let stem = playlist_path.file_stem().and_then(|name| name.to_str())
        .ok_or("library.error.playlistNotFound")?;
    if playlist_file_path_for_id(library_root, stem).is_ok() {
        return Err("library.error.playlistRestoreConflict".to_owned());
    }
    let paths = playlist_files_with_artwork(&playlist_path);
    move_playlist_files(&paths, &playlist_dir)?;
    fs::remove_dir(&archive_dir).map_err(to_error_string)?;
    Ok(())
}

pub fn remove_playlist_track(
    app: &AppHandle,
    request: RemovePlaylistTrackRequest,
) -> Result<PlaylistRecord, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let library_root = current_library_root(app)?;
    let (playlist_path, mut playlist_file) =
        editable_playlist_file_for_id(&library_root, &request.playlist_id)?;
    if request.track_index >= playlist_file.track_paths.len() {
        return Err(format!(
            "library.error.playlistTrackNotFound\t{}",
            request.track_index
        ));
    }

    playlist_file.track_paths.remove(request.track_index);
    write_playlist_file(&playlist_path, &playlist_file)?;

    load_playlist(app, &request.playlist_id)
}

pub fn load_playlist(app: &AppHandle, playlist_id: &str) -> Result<PlaylistRecord, String> {
    let library_root = current_library_root(app)?;
    let database_path = required_app_database_path(app)?;
    let connection = open_database_for_read(&database_path)?;
    load_playlist_by_id(&library_root, &connection, playlist_id)
}

pub fn reorder_playlist_track(
    app: &AppHandle,
    request: ReorderPlaylistTrackRequest,
) -> Result<LibrarySnapshot, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let library_root = current_library_root(app)?;
    let (playlist_path, mut playlist_file) =
        editable_playlist_file_for_id(&library_root, &request.playlist_id)?;
    if request.from_index >= playlist_file.track_paths.len()
        || request.to_index >= playlist_file.track_paths.len()
    {
        return Err("library.error.playlistTrackNotFound".to_owned());
    }
    if request.from_index != request.to_index {
        let track_path = playlist_file.track_paths.remove(request.from_index);
        playlist_file
            .track_paths
            .insert(request.to_index, track_path);
        write_playlist_file(&playlist_path, &playlist_file)?;
    }

    load_snapshot(app)
}

pub fn update_playlist_artwork(
    app: &AppHandle,
    request: PlaylistArtworkUpdateRequest,
) -> Result<PlaylistArtworkUpdateResult, String> {
    let _mutation_guard = lock_playlist_mutations()?;
    let library_root = current_library_root(app)?;
    update_playlist_artwork_file(&library_root, request)
}

pub(super) fn update_playlist_artwork_file(
    library_root: &Path,
    request: PlaylistArtworkUpdateRequest,
) -> Result<PlaylistArtworkUpdateResult, String> {
    let artwork_source_path = request.artwork_path.trim();
    if artwork_source_path.is_empty() {
        return Err("library.error.emptyArtworkPath".to_owned());
    }

    let artwork_bytes = fs::read(artwork_source_path).map_err(to_error_string)?;
    let extension = sniff_picture_extension(&artwork_bytes)
        .ok_or_else(|| "library.error.unsupportedArtwork".to_owned())?;

    let (playlist_path, mut playlist_file) =
        editable_playlist_file_for_id(&library_root, &request.playlist_id)?;
    let playlist_stem = playlist_path
        .file_stem()
        .and_then(|stem| stem.to_str())
        .ok_or_else(|| format!("library.error.playlistNotFound\t{}", request.playlist_id))?;
    let artwork_path = playlist_path.with_file_name(format!("{playlist_stem}.{extension}"));

    let previous_artwork_path = playlist_file.artwork_path.clone();

    fs::write(&artwork_path, artwork_bytes).map_err(to_error_string)?;
    playlist_file.artwork_path = Some(artwork_path.to_string_lossy().into_owned());
    write_playlist_file(&playlist_path, &playlist_file)?;
    if let Some(previous_artwork_path) = previous_artwork_path.as_deref() {
        let previous_path = Path::new(previous_artwork_path);
        if previous_path != artwork_path && previous_path.parent() == artwork_path.parent() {
            let _ = fs::remove_file(previous_path);
        }
    }

    Ok(PlaylistArtworkUpdateResult {
        playlist_id: playlist_file.id,
        artwork_path: artwork_path.to_string_lossy().into_owned(),
    })
}

pub(super) fn editable_playlist_file_for_id(
    library_root: &Path,
    playlist_id: &str,
) -> Result<(PathBuf, PlaylistFile), String> {
    let playlist_path = playlist_file_path_for_id(library_root, playlist_id)?;
    if !playlist_path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| extension.eq_ignore_ascii_case(PLAYLIST_EXTENSION))
        .unwrap_or(false)
    {
        return Err(format!("library.error.playlistReadOnly\t{playlist_id}"));
    }
    let playlist_file = read_mplaylist_file(&playlist_path)?;
    Ok((playlist_path, playlist_file))
}

pub(super) fn read_mplaylist_file(path: &Path) -> Result<PlaylistFile, String> {
    let text = fs::read_to_string(path).map_err(to_error_string)?;
    serde_json::from_str(&text).map_err(to_error_string)
}

pub(super) fn write_playlist_file(path: &Path, playlist_file: &PlaylistFile) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(playlist_file).map_err(to_error_string)?;
    atomic_file::write(path, &bytes).map_err(to_error_string)
}

pub(super) fn playlist_file_path_for_id(
    library_root: &Path,
    playlist_id: &str,
) -> Result<PathBuf, String> {
    let playlist_dir = playlist_dir_for_root(library_root);
    for extension in [PLAYLIST_EXTENSION, "m3u", "m3u8", PLS_EXTENSION] {
        let playlist_path = playlist_dir.join(format!("{playlist_id}.{extension}"));
        if playlist_path.is_file() {
            return Ok(playlist_path);
        }
    }
    Err(format!("library.error.playlistNotFound\t{playlist_id}"))
}

pub(super) fn unique_generated_playlist_id(playlist_dir: &Path) -> Result<String, String> {
    let base = format!("playlist-{}", unix_timestamp_millis()?);
    let mut candidate = base.clone();
    let mut suffix = 2usize;
    while playlist_dir
        .join(format!("{candidate}.{PLAYLIST_EXTENSION}"))
        .exists()
    {
        candidate = format!("{base}-{suffix}");
        suffix += 1;
    }
    Ok(candidate)
}

#[cfg(test)]
mod recovery_tests {
    use super::*;

    fn fixture() -> PathBuf {
        let root = super::super::tests::unique_temp_dir();
        fs::create_dir_all(playlist_dir_for_root(&root)).unwrap();
        root
    }

    #[test]
    fn archive_and_restore_preserve_artwork_order_and_duplicates() {
        let root = fixture();
        let dir = playlist_dir_for_root(&root);
        let playlist_path = dir.join("repeat.mplaylist");
        let original = PlaylistFile {
            version: 1,
            id: "repeat".to_owned(),
            name: "A → B → A".to_owned(),
            artwork_path: Some(dir.join("repeat.png").to_string_lossy().into_owned()),
            track_paths: vec!["a.mp3".to_owned(), "b.mp3".to_owned(), "a.mp3".to_owned()],
        };
        write_playlist_file(&playlist_path, &original).unwrap();
        fs::write(dir.join("repeat.png"), b"artwork").unwrap();

        archive_playlist_file(&playlist_path).unwrap();
        assert!(!playlist_path.exists());
        assert!(!dir.join("repeat.png").exists());
        let deleted = list_deleted_playlists_for_root(&root).unwrap();
        assert_eq!(deleted.len(), 1);
        assert_eq!(deleted[0].name, original.name);
        assert_eq!(deleted[0].track_count, 3);

        restore_deleted_playlist_for_root(&root, &deleted[0].archive_id).unwrap();
        assert_eq!(read_mplaylist_file(&playlist_path).unwrap(), original);
        assert_eq!(fs::read(dir.join("repeat.png")).unwrap(), b"artwork");
        assert!(list_deleted_playlists_for_root(&root).unwrap().is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn restore_never_overwrites_a_new_playlist_or_artwork() {
        let root = fixture();
        let dir = playlist_dir_for_root(&root);
        let path = dir.join("repeat.mplaylist");
        fs::write(&path, b"old").unwrap();
        archive_playlist_file(&path).unwrap();
        let archive_id = list_deleted_playlists_for_root(&root).unwrap()[0].archive_id.clone();
        fs::write(&path, b"new").unwrap();
        assert!(restore_deleted_playlist_for_root(&root, &archive_id).is_err());
        assert_eq!(fs::read(&path).unwrap(), b"new");
        assert!(restore_deleted_playlist_for_root(&root, "../repeat").is_err());
        fs::remove_dir_all(root).unwrap();
    }
}

pub(super) fn load_all_tracks_by_playlist_path(
    library_root: &Path,
    connection: &Connection,
) -> Result<HashMap<String, TrackRecord>, String> {
    let mut statement = connection
        .prepare(
            "SELECT tracks.uuid,
                    tracks.title,
                    tracks.artist,
                    tracks.duration_seconds,
                    tracks.track_number,
                    tracks.disc_number,
                    tracks.file_path,
                    tracks.lyrics IS NOT NULL AND TRIM(tracks.lyrics) != '',
                    COALESCE(track_user_state.is_favorite, 0),
                    track_user_state.rating
             FROM tracks
             LEFT JOIN track_user_state ON track_user_state.track_uuid = tracks.uuid
             ORDER BY tracks.file_path COLLATE NOCASE",
        )
        .map_err(to_error_string)?;

    let rows = statement
        .query_map([], |row| {
            Ok(TrackRecord {
                id: row.get(0)?,
                uuid: row.get(0)?,
                title: repair_mojibake(&row.get::<_, String>(1)?),
                artist: repair_mojibake(&row.get::<_, String>(2)?),
                duration_seconds: row.get(3)?,
                track_number: row.get(4)?,
                disc_number: row.get(5)?,
                file_path: row.get(6)?,
                has_lyrics: row.get(7)?,
                is_favorite: row.get::<_, i64>(8)? != 0,
                rating: row.get(9)?,
            })
        })
        .map_err(to_error_string)?;

    let mut tracks = HashMap::new();
    for track_result in rows {
        let track = track_result.map_err(to_error_string)?;
        tracks.insert(
            playlist_track_path(library_root, &track.file_path),
            track.clone(),
        );
        tracks.insert(track.file_path.replace('\\', "/"), track);
    }
    Ok(tracks)
}

pub(super) fn load_playlists(
    library_root: &Path,
    connection: &Connection,
) -> Result<Vec<PlaylistRecord>, String> {
    let playlist_dir = playlist_dir_for_root(library_root);
    if !playlist_dir.is_dir() {
        return Ok(Vec::new());
    }

    let tracks_by_path = load_all_tracks_by_playlist_path(library_root, connection)?;
    let mut playlists = Vec::new();
    for entry_result in fs::read_dir(&playlist_dir).map_err(to_error_string)? {
        let entry = entry_result.map_err(to_error_string)?;
        let path = entry.path();
        let is_playlist = is_supported_playlist_path(&path);
        if !is_playlist {
            continue;
        }

        let Some(playlist_file) = load_playlist_file_best_effort(library_root, &path) else {
            continue;
        };
        playlists.push(playlist_record_from_file(
            &path,
            playlist_file,
            &tracks_by_path,
        ));
    }

    playlists.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then_with(|| left.id.cmp(&right.id))
    });
    Ok(playlists)
}

pub(super) fn load_playlist_by_id(
    library_root: &Path,
    connection: &Connection,
    playlist_id: &str,
) -> Result<PlaylistRecord, String> {
    let playlist_path = playlist_file_path_for_id(library_root, playlist_id)?;
    let playlist_file = load_playlist_file_best_effort(library_root, &playlist_path)
        .ok_or_else(|| format!("library.error.playlistNotFound\t{playlist_id}"))?;
    let tracks_by_path = load_all_tracks_by_playlist_path(library_root, connection)?;
    Ok(playlist_record_from_file(
        &playlist_path,
        playlist_file,
        &tracks_by_path,
    ))
}

fn playlist_record_from_file(
    playlist_path: &Path,
    playlist_file: PlaylistFile,
    tracks_by_path: &HashMap<String, TrackRecord>,
) -> PlaylistRecord {
    let (missing_track_paths, track_indexes, tracks) =
        resolve_playlist_tracks(&playlist_file.track_paths, tracks_by_path);
    PlaylistRecord {
        id: playlist_file.id,
        name: playlist_file.name,
        file_path: playlist_path.to_string_lossy().into_owned(),
        artwork_path: existing_artwork_path(playlist_file.artwork_path),
        track_count: playlist_file.track_paths.len(),
        missing_track_paths,
        track_indexes,
        tracks,
    }
}

pub(super) fn resolve_playlist_tracks(
    track_paths: &[String],
    tracks_by_path: &HashMap<String, TrackRecord>,
) -> (Vec<String>, Vec<usize>, Vec<TrackRecord>) {
    let mut missing_track_paths = Vec::new();
    let mut track_indexes = Vec::new();
    let tracks = track_paths
        .iter()
        .enumerate()
        .filter_map(|(track_index, track_path)| {
            let normalized_path = track_path.replace('\\', "/");
            let track = tracks_by_path.get(&normalized_path).cloned();
            if track.is_some() {
                track_indexes.push(track_index);
            } else {
                missing_track_paths.push(normalized_path);
            }
            track
        })
        .collect();
    (missing_track_paths, track_indexes, tracks)
}

pub(super) fn is_supported_playlist_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .map(|extension| {
            extension.eq_ignore_ascii_case(PLAYLIST_EXTENSION)
                || extension.eq_ignore_ascii_case(PLS_EXTENSION)
                || M3U_EXTENSIONS
                    .iter()
                    .any(|m3u_extension| extension.eq_ignore_ascii_case(m3u_extension))
        })
        .unwrap_or(false)
}

pub(super) fn load_playlist_file_best_effort(
    library_root: &Path,
    path: &Path,
) -> Option<PlaylistFile> {
    let extension = path.extension().and_then(|extension| extension.to_str())?;
    let text = fs::read_to_string(path).ok()?;
    if extension.eq_ignore_ascii_case(PLAYLIST_EXTENSION) {
        serde_json::from_str(&text).ok()
    } else if extension.eq_ignore_ascii_case(PLS_EXTENSION) {
        Some(parse_pls_playlist(library_root, path, &text))
    } else if M3U_EXTENSIONS
        .iter()
        .any(|m3u_extension| extension.eq_ignore_ascii_case(m3u_extension))
    {
        Some(parse_m3u_playlist(library_root, path, &text))
    } else {
        None
    }
}

pub(super) fn parse_m3u_playlist(library_root: &Path, path: &Path, text: &str) -> PlaylistFile {
    let track_paths = text
        .trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('#'))
        .map(|line| normalize_playlist_entry_path(library_root, path, line))
        .collect();

    PlaylistFile {
        version: 1,
        id: playlist_id_from_path(path),
        name: playlist_name_from_path(path),
        artwork_path: None,
        track_paths,
    }
}

pub(super) fn parse_pls_playlist(library_root: &Path, path: &Path, text: &str) -> PlaylistFile {
    let mut entries = text
        .lines()
        .filter_map(|line| line.split_once('='))
        .filter_map(|(key, value)| {
            let key = key.trim().to_ascii_lowercase();
            let index = key.strip_prefix("file")?.parse::<usize>().ok()?;
            Some((
                index,
                normalize_playlist_entry_path(library_root, path, value.trim()),
            ))
        })
        .collect::<Vec<_>>();
    entries.sort_by_key(|(index, _)| *index);

    PlaylistFile {
        version: 1,
        id: playlist_id_from_path(path),
        name: playlist_name_from_path(path),
        artwork_path: None,
        track_paths: entries
            .into_iter()
            .map(|(_, track_path)| track_path)
            .collect(),
    }
}

pub(super) fn normalize_playlist_entry_path(
    library_root: &Path,
    playlist_path: &Path,
    entry: &str,
) -> String {
    let entry_path = Path::new(entry);
    let entry_is_rooted_without_prefix = is_rooted_without_prefix(entry_path);
    let path = if entry_path.is_absolute() {
        entry_path.to_path_buf()
    } else {
        playlist_path
            .parent()
            .unwrap_or(library_root)
            .join(entry_path)
    };
    let normalized_path = normalize_lexical_path(&path);
    let track_path = playlist_track_path(library_root, &normalized_path.to_string_lossy());
    if entry_is_rooted_without_prefix {
        strip_windows_drive_prefix(&track_path).to_owned()
    } else {
        track_path
    }
}

pub(super) fn normalize_lexical_path(path: &Path) -> PathBuf {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normalized.pop();
            }
            _ => normalized.push(component.as_os_str()),
        }
    }
    normalized
}

fn is_rooted_without_prefix(path: &Path) -> bool {
    matches!(path.components().next(), Some(Component::RootDir))
}

pub(super) fn strip_windows_drive_prefix(path: &str) -> &str {
    let bytes = path.as_bytes();
    if bytes.len() >= 3 && bytes[1] == b':' && bytes[2] == b'/' && bytes[0].is_ascii_alphabetic() {
        &path[3..]
    } else {
        path
    }
}

pub(super) fn playlist_id_from_path(path: &Path) -> String {
    path.file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| format!("playlist-{}", unix_timestamp_millis().unwrap_or(0)))
}

pub(super) fn playlist_name_from_path(path: &Path) -> String {
    path.file_stem()
        .and_then(|stem| stem.to_str())
        .filter(|stem| !stem.trim().is_empty())
        .map(str::to_owned)
        .unwrap_or_else(|| "Playlist".to_owned())
}
