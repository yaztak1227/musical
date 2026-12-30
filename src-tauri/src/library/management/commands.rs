use std::path::Path;
use tauri::{async_runtime::spawn_blocking, AppHandle};

use super::{
    batch_relink::{BatchRelinkResult, MissingTrack},
    transfers::{AppearancePreferences, RelinkRequest, RestorePreview, RestoreResult},
    BulkTagPatch, BulkTagPreview, BulkTagPreviewRow, BulkTagResult, ManagementSnapshot,
    RelinkMapping, SmartPlaylist,
};

async fn background<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
pub(crate) async fn library_management_snapshot(
    app: AppHandle,
) -> Result<ManagementSnapshot, String> {
    background(move || super::snapshot(&app)).await
}

#[tauri::command]
pub(crate) async fn library_set_auto_update(app: AppHandle, enabled: bool) -> Result<(), String> {
    background(move || super::set_auto_update(&app, enabled)).await
}

#[tauri::command]
pub(crate) async fn library_save_smart_playlist(
    app: AppHandle,
    playlist: SmartPlaylist,
) -> Result<Vec<SmartPlaylist>, String> {
    background(move || super::update_smart_playlist(&app, playlist)).await
}

#[tauri::command]
pub(crate) async fn library_delete_smart_playlist(
    app: AppHandle,
    id: String,
) -> Result<Vec<SmartPlaylist>, String> {
    background(move || super::delete_smart_playlist(&app, &id)).await
}

#[tauri::command]
pub(crate) async fn library_bulk_edit_tags(
    app: AppHandle,
    ids: Vec<String>,
    patch: BulkTagPatch,
    expected: Vec<BulkTagPreviewRow>,
) -> Result<BulkTagResult, String> {
    background(move || super::bulk_edit_tags(&app, ids, patch, expected)).await
}

#[tauri::command]
pub(crate) async fn library_preview_bulk_tags(
    app: AppHandle,
    ids: Vec<String>,
    patch: BulkTagPatch,
) -> Result<BulkTagPreview, String> {
    background(move || super::preview_bulk_tags(&app, ids, patch)).await
}

#[tauri::command]
pub(crate) async fn library_undo_bulk_tags(
    app: AppHandle,
    rows: Vec<BulkTagPreviewRow>,
) -> Result<BulkTagResult, String> {
    background(move || super::undo_bulk_tags(&app, rows)).await
}

#[tauri::command]
pub(crate) async fn library_import_m3u(
    app: AppHandle,
    file_path: String,
) -> Result<String, String> {
    background(move || super::import_m3u(&app, Path::new(&file_path))).await
}

#[tauri::command]
pub(crate) async fn library_export_m3u(
    app: AppHandle,
    playlist_id: String,
    file_path: String,
) -> Result<(), String> {
    background(move || super::export_m3u(&app, &playlist_id, Path::new(&file_path))).await
}

#[tauri::command]
pub(crate) async fn library_relink_track(
    app: AppHandle,
    request: RelinkRequest,
) -> Result<(), String> {
    background(move || super::relink(&app, request)).await
}

#[tauri::command]
pub(crate) async fn library_preview_batch_relink(
    app: AppHandle,
) -> Result<Vec<MissingTrack>, String> {
    background(move || super::preview_batch_relink(&app)).await
}

#[tauri::command]
pub(crate) async fn library_apply_batch_relink(
    app: AppHandle,
    mappings: Vec<RelinkMapping>,
) -> Result<BatchRelinkResult, String> {
    background(move || super::apply_batch_relink(&app, mappings)).await
}

#[tauri::command]
pub(crate) async fn library_save_backup(
    app: AppHandle,
    file_path: String,
    appearance: AppearancePreferences,
) -> Result<(), String> {
    background(move || super::save_backup(&app, Path::new(&file_path), appearance)).await
}

#[tauri::command]
pub(crate) async fn library_restore_backup(
    app: AppHandle,
    file_path: String,
    expected_fingerprint: String,
) -> Result<RestoreResult, String> {
    background(move || super::restore_backup(&app, Path::new(&file_path), &expected_fingerprint))
        .await
}

#[tauri::command]
pub(crate) async fn library_preview_restore_backup(
    app: AppHandle,
    file_path: String,
) -> Result<RestorePreview, String> {
    background(move || super::preview_restore_backup(&app, Path::new(&file_path))).await
}
