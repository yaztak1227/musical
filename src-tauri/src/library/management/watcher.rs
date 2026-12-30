use crate::{app_settings, library::sidecar};
use rusqlite::Connection;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    thread,
    time::{Duration, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter};

use super::FILE_UPDATE_LOCK;
use crate::library::{
    database_path_for_root, find_audio_files, open_database_for_read, scan_folder_with_progress,
    to_error_string, track_uuid,
};

const POLL_INTERVAL: Duration = Duration::from_secs(10);
const UPDATED_EVENT: &str = "musical-library-auto-updated";

type FileVersions = BTreeMap<String, (i64, i64)>;
type LibraryFiles = (PathBuf, (FileVersions, sidecar::Versions));

pub(crate) fn start_watcher(app: AppHandle) {
    if let Err(error) = thread::Builder::new()
        .name("musical-library-watcher".to_owned())
        .spawn(move || run_watcher(&app))
    {
        log::error!("Failed to start library watcher: {error}");
    }
}

fn run_watcher(app: &AppHandle) {
    let mut indexed = None;
    let mut pending = None;
    loop {
        thread::sleep(POLL_INTERVAL);
        let Ok(settings) = app_settings::load(app) else {
            continue;
        };
        let root = settings.last_library_path.map(PathBuf::from);
        let Some(root) = root.filter(|root| settings.automatic_library_updates && root.is_dir())
        else {
            indexed = None;
            pending = None;
            continue;
        };

        let Ok(_guard) = FILE_UPDATE_LOCK.try_lock() else {
            continue;
        };
        match check_library(app, &root, &mut indexed, &mut pending) {
            Ok(updated) if updated => {
                let _ = app.emit(UPDATED_EVENT, ());
            }
            Ok(_) => {}
            Err(error) => log::warn!("Automatic library update failed: {error}"),
        }
    }
}

fn check_library(
    app: &AppHandle,
    root: &Path,
    indexed: &mut Option<LibraryFiles>,
    pending: &mut Option<LibraryFiles>,
) -> Result<bool, String> {
    let settings = app_settings::load(app)?;
    if !settings.automatic_library_updates
        || settings.last_library_path.as_deref().map(Path::new) != Some(root)
    {
        return Ok(false);
    }

    let files = current_files(root)?;
    if indexed
        .as_ref()
        .is_some_and(|(path, observed)| path == root && observed == &files)
    {
        *pending = None;
        return Ok(false);
    }
    // Wait for two matching samples before opening changed files. Large
    // copies can be visible to the directory walker before they are readable.
    if !pending
        .as_ref()
        .is_some_and(|(path, observed)| path == root && observed == &files)
    {
        *pending = Some((root.to_owned(), files));
        return Ok(false);
    }

    let db_path = database_path_for_root(root);
    let connection = open_database_for_read(&db_path)?;
    let indexed_in_database = (
        indexed_files(&connection)?,
        sidecar::indexed_versions(&connection)?,
    );
    drop(connection);
    let changed = files != indexed_in_database;

    if changed {
        scan_folder_with_progress(app, &root.to_string_lossy(), false)?;
    }
    *indexed = Some((root.to_owned(), files));
    *pending = None;
    Ok(changed)
}

fn current_files(root: &Path) -> Result<(FileVersions, sidecar::Versions), String> {
    let (paths, errors) = find_audio_files(root);
    if errors > 0 {
        return Err(format!(
            "{errors} audio directory entries could not be read"
        ));
    }
    let sidecars = sidecar::versions(root, &paths)?;
    let files = paths
        .into_iter()
        .map(|path| {
            let metadata = fs::metadata(&path).map_err(to_error_string)?;
            let modified = metadata.modified().map_err(to_error_string)?;
            let modified = modified
                .duration_since(UNIX_EPOCH)
                .map_err(to_error_string)?;
            Ok((
                track_uuid(root, &path)?,
                (modified.as_millis() as i64, metadata.len() as i64),
            ))
        })
        .collect::<Result<FileVersions, String>>()?;
    Ok((files, sidecars))
}

fn indexed_files(connection: &Connection) -> Result<FileVersions, String> {
    let mut query = connection
        .prepare("SELECT uuid, file_mtime, file_size FROM tracks")
        .map_err(to_error_string)?;
    let rows = query
        .query_map([], |row| Ok((row.get(0)?, (row.get(1)?, row.get(2)?))))
        .map_err(to_error_string)?;
    rows.collect::<Result<_, _>>().map_err(to_error_string)
}
