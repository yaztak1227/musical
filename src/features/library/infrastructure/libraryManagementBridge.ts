import { invoke } from "@tauri-apps/api/core";
import type {
  LibraryManagementSnapshot,
  SmartPlaylist,
  HistoryEntry,
} from "@/features/library/domain/libraryManagement";
import type { SoundProfile } from "@/features/discovery/mix";

export type BulkTagPatch = {
  artist: string | null;
  albumTitle: string | null;
  genre: string | null;
  year: number | null;
};

export type BulkTagResult = {
  updatedFiles: number;
  failedFiles: { filePath: string; reason: string }[];
  undoFiles: BulkTagPreviewRow[];
};

export type BulkTagValues = { artist: string | null; albumTitle: string | null; genre: string | null; recordingDate: string | null; yearText: string | null };
export type BulkTagPreviewRow = { id: string; filePath: string; before: BulkTagValues; after: BulkTagValues };
export type BulkTagPreview = { rows: BulkTagPreviewRow[]; failedFiles: BulkTagResult["failedFiles"] };

export type AppearancePreferences = { locale: string | null; theme: string | null };

export function loadLibraryManagement() {
  return invoke<LibraryManagementSnapshot>("library_management_snapshot");
}

export function loadSoundProfiles() {
  return invoke<SoundProfile[]>("sound_profiles");
}

export function recordListeningHistory(trackId: string) {
  return invoke<void>("library_history_record", { trackId });
}

export function setListeningHistoryEnabled(enabled: boolean) {
  return invoke<void>("library_history_set_enabled", { enabled });
}

export function clearListeningHistory() {
  return invoke<void>("library_history_clear");
}

export function loadListeningHistoryOnDay(start: number, end: number) {
  return invoke<HistoryEntry[]>("library_history_on_day", { start, end });
}

export function setLibraryAutoUpdate(enabled: boolean) {
  return invoke<void>("library_set_auto_update", { enabled });
}

export function saveSmartPlaylist(playlist: SmartPlaylist) {
  return invoke<SmartPlaylist[]>("library_save_smart_playlist", { playlist });
}

export function deleteSmartPlaylist(id: string) {
  return invoke<SmartPlaylist[]>("library_delete_smart_playlist", { id });
}

export function previewBulkTags(ids: string[], patch: BulkTagPatch) {
  return invoke<BulkTagPreview>("library_preview_bulk_tags", { ids, patch });
}

export function bulkEditTags(ids: string[], patch: BulkTagPatch, expected: BulkTagPreviewRow[]) {
  return invoke<BulkTagResult>("library_bulk_edit_tags", { ids, patch, expected });
}

export function undoBulkTags(rows: BulkTagPreviewRow[]) {
  return invoke<BulkTagResult>("library_undo_bulk_tags", { rows });
}

export function importPlaylistFile(filePath: string) {
  return invoke<string>("library_import_m3u", { filePath });
}

export function exportPlaylistFile(playlistId: string, filePath: string) {
  return invoke<void>("library_export_m3u", { playlistId, filePath });
}

export function relinkPlaylistTrack(request: {
  playlistId: string;
  originalIndex: number;
  originalPath: string;
  replacementId: string;
}) {
  return invoke<void>("library_relink_track", { request });
}

export type MissingTrack = {
  oldId: string;
  playlistCount: number;
  favorite: boolean;
  rating: number | null;
  candidates: { id: string; filePath: string }[];
};

export function previewBatchRelink() {
  return invoke<MissingTrack[]>("library_preview_batch_relink");
}

export function applyBatchRelink(mappings: { oldId: string; replacementId: string }[]) {
  return invoke<{ playlistEntries: number; transferredStates: number }>("library_apply_batch_relink", { mappings });
}

export function saveLibraryBackup(filePath: string, appearance: AppearancePreferences) {
  return invoke<void>("library_save_backup", { filePath, appearance });
}

export type RestorePreview = {
  fingerprint: string;
  added: RestorePreviewItem[];
  overwritten: RestorePreviewItem[];
  missing: RestorePreviewItem[];
  unchanged: RestorePreviewItem[];
};

export type RestorePreviewItem = { kind: "playlist" | "smartPlaylist" | "trackState" | "playlistTrack"; id: string; name: string };

export function previewLibraryBackup(filePath: string) {
  return invoke<RestorePreview>("library_preview_restore_backup", { filePath });
}

export function restoreLibraryBackup(filePath: string, expectedFingerprint: string) {
  return invoke<{ appearance: AppearancePreferences; playlists: number; trackStates: number; unmatchedTrackIds: string[] }>(
    "library_restore_backup",
    { filePath, expectedFingerprint },
  );
}
