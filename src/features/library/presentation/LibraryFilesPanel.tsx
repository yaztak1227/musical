import { confirm, open, save } from "@tauri-apps/plugin-dialog";
import { Download, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { locales } from "@/i18n";
import { isThemeName, type TFunction } from "@/types/app";
import type { Playlist } from "@/types/audio";
import { storeLocale, storeThemeName } from "@/features/preferences/infrastructure/localStoragePreferencesRepository";
import { getMissingPlaylistEntries, matchLibraryQuery, type LibraryTrack } from "../domain/libraryManagement";
import {
  exportPlaylistFile,
  importPlaylistFile,
  relinkPlaylistTrack,
  restoreLibraryBackup,
  previewLibraryBackup,
  saveLibraryBackup,
  setLibraryAutoUpdate,
  type RestorePreview,
} from "../infrastructure/libraryManagementBridge";
import type { LibraryToolsProps, RunLibraryAction } from "./LibraryTools";
import { BatchRelinkPanel } from "./BatchRelinkPanel";

type Props = Pick<LibraryToolsProps, "onRefresh" | "playlists" | "t"> & {
  autoUpdate: boolean;
  busy: boolean;
  canEdit: boolean;
  canSetAutoUpdate: boolean;
  onUpdateAutoUpdate: (enabled: boolean) => void;
  run: RunLibraryAction;
  tracks: LibraryTrack[];
};

const m3uFilters = [{ name: "M3U / M3U8", extensions: ["m3u8", "m3u"] }];
const backupFilters = [{ name: "JSON", extensions: ["json"] }];
const backupPreviewGroups = [
  { field: "added", label: "libraryExtra.backupAdded" },
  { field: "overwritten", label: "libraryExtra.backupOverwritten" },
  { field: "missing", label: "libraryExtra.backupMissing" },
] as const;
const backupItemLabels = {
  playlist: "libraryExtra.backupItemPlaylist",
  smartPlaylist: "libraryExtra.backupItemSmartPlaylist",
  trackState: "libraryExtra.backupItemTrackState",
  playlistTrack: "libraryExtra.backupItemPlaylistTrack",
} as const;

export function LibraryFilesPanel({
  autoUpdate, busy, canEdit, canSetAutoUpdate, onRefresh, onUpdateAutoUpdate, playlists, run, tracks, t,
}: Props) {
  const [exportId, setExportId] = useState("");
  const [restoreSelection, setRestoreSelection] = useState<{ filePath: string; preview: RestorePreview } | null>(null);
  const [unmatchedTrackIds] = useState<string[]>(() => {
    try {
      const stored = window.sessionStorage.getItem("musical.backupUnmatchedTracks");
      return stored ? JSON.parse(stored) as string[] : [];
    } catch { return []; }
  });
  useEffect(() => {
    if (unmatchedTrackIds.length > 0) window.sessionStorage.removeItem("musical.backupUnmatchedTracks");
  }, [unmatchedTrackIds]);
  const exportPlaylist = playlists.find((playlist) => String(playlist.id) === exportId);

  return (
    <>
      <label className="library-tools-check">
        <input
          checked={autoUpdate}
          disabled={busy || !canSetAutoUpdate}
          onChange={(event) => {
            const enabled = event.currentTarget.checked;
            void run(async () => {
              await setLibraryAutoUpdate(enabled);
              onUpdateAutoUpdate(enabled);
              return undefined;
            });
          }}
          type="checkbox"
        />
        {t("libraryExtra.autoUpdate")}
      </label>
      <section className="library-tools-section">
        <h3>{t("libraryExtra.playlistFiles")}</h3>
        <div className="library-tools-actions">
          <Button
            disabled={busy || !canEdit}
            onClick={() => void run(async () => {
              const filePath = await open({ multiple: false, filters: m3uFilters });
              if (!filePath) return;
              await importPlaylistFile(filePath);
              await onRefresh();
              return t("libraryExtra.imported");
            })}
            type="button"
            variant="outline"
          >
            <Download />{t("libraryExtra.importM3u")}
          </Button>
        </div>
        <div className="library-tools-controls">
          <label>
            {t("libraryExtra.playlist")}
            <select value={exportId} onChange={(event) => setExportId(event.currentTarget.value)}>
              <option value="">{t("libraryExtra.choosePlaylist")}</option>
              {playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
            </select>
          </label>
        </div>
        <Button
          disabled={busy || !canEdit || !exportPlaylist}
          onClick={() => void run(async () => {
            if (!exportPlaylist) return;
            const name = exportPlaylist.name.replace(/[\/\\:*?"<>|]/g, "-");
            const filePath = await save({ defaultPath: `${name}.m3u8`, filters: m3uFilters });
            if (!filePath) return;
            await exportPlaylistFile(String(exportPlaylist.id), filePath);
            return t("libraryExtra.exported");
          })}
          type="button"
          variant="outline"
        >
          <Upload />{t("libraryExtra.exportM3u")}
        </Button>
      </section>
      <RelinkPanel
        busy={busy || !canEdit}
        onRefresh={onRefresh}
        playlists={playlists}
        run={run}
        tracks={tracks}
        t={t}
      />
      <BatchRelinkPanel busy={busy || !canEdit} onRefresh={onRefresh} run={run} t={t} />
      <section className="library-tools-section">
        <h3>{t("libraryExtra.backups")}</h3>
        <div className="library-tools-actions">
          <Button
            disabled={busy || !canEdit}
            onClick={() => void run(async () => {
              const filePath = await save({ defaultPath: "musical-backup.json", filters: backupFilters });
              if (!filePath) return;
              await saveLibraryBackup(filePath, {
                theme: window.localStorage.getItem("musical.theme"),
                locale: window.localStorage.getItem("musical.locale"),
              });
              return t("libraryExtra.backupSaved");
            })}
            type="button"
            variant="outline"
          >
            {t("libraryExtra.saveBackup")}
          </Button>
          <Button
            disabled={busy || !canEdit}
            onClick={() => void run(async () => {
              const filePath = await open({ multiple: false, filters: backupFilters });
              if (!filePath) return;
              setRestoreSelection({ filePath, preview: await previewLibraryBackup(filePath) });
              return undefined;
            })}
            type="button"
            variant="outline"
          >
            {t("libraryExtra.previewBackup")}
          </Button>
        </div>
        {restoreSelection && <div className="library-tools-backup-preview">
          <p>{restoreSelection.filePath}</p>
          {backupPreviewGroups.map(({ field, label }) => <div key={field}>
            <strong>{t(label)}: {restoreSelection.preview[field].length}</strong>
            <ul>{restoreSelection.preview[field].map((item, index) => <li key={`${item.kind}-${item.id}-${index}`}>
              {t(backupItemLabels[item.kind])} · {item.name}
            </li>)}</ul>
          </div>)}
          <Button disabled={busy || !canEdit} onClick={() => void run(async () => {
              if (!await confirm(t("libraryExtra.restoreConfirm"), { kind: "warning" })) return;
              const { appearance, unmatchedTrackIds: unmatched } = await restoreLibraryBackup(restoreSelection.filePath, restoreSelection.preview.fingerprint);
              window.sessionStorage.setItem("musical.backupUnmatchedTracks", JSON.stringify(unmatched));
              if (appearance.locale && locales.includes(appearance.locale)) storeLocale(appearance.locale);
              if (isThemeName(appearance.theme)) storeThemeName(appearance.theme);
              window.location.reload();
              return undefined;
            })} type="button" variant="outline">
            {t("libraryExtra.restoreBackup")}
          </Button>
          <Button disabled={busy} onClick={() => setRestoreSelection(null)} type="button" variant="ghost">{t("libraryExtra.cancelRestore")}</Button>
        </div>}
        {unmatchedTrackIds.length > 0 && <div className="library-tools-backup-preview">
          <strong>{t("libraryExtra.backupUnmatchedAfter", { count: unmatchedTrackIds.length })}</strong>
          <ul>{unmatchedTrackIds.map((id) => <li key={id}>{id}</li>)}</ul>
        </div>}
      </section>
    </>
  );
}

function RelinkPanel({ busy, onRefresh, playlists, run, tracks, t }: {
  busy: boolean;
  onRefresh: () => void | Promise<void>;
  playlists: Playlist[];
  run: RunLibraryAction;
  tracks: LibraryTrack[];
  t: TFunction;
}) {
  const [playlistId, setPlaylistId] = useState("");
  const [entryIndex, setEntryIndex] = useState<number | null>(null);
  const [replacementId, setReplacementId] = useState("");
  const [query, setQuery] = useState("");
  const available = playlists.filter((item) => item.missingTrackPaths.length && item.filePath.toLowerCase().endsWith(".mplaylist"));
  const playlist = available.find((item) => String(item.id) === playlistId);
  const missingEntries = playlist ? getMissingPlaylistEntries(playlist) : [];
  const entry = missingEntries.find((item) => item.index === entryIndex);
  const candidates = useMemo(() => {
    if (!query.trim()) return [];
    return tracks.filter((row) => row.track.filePath && matchLibraryQuery(row, query)).slice(0, 50);
  }, [tracks, query]);
  return (
    <section className="library-tools-section">
      <h3>{t("libraryExtra.relink")}</h3>
      {available.length === 0 ? <p>{t("libraryExtra.noMissingEntries")}</p> : (
        <>
          <div className="library-tools-controls">
            <label>
              {t("libraryExtra.playlist")}
              <select value={playlistId} onChange={(event) => {
                setPlaylistId(event.currentTarget.value);
                setEntryIndex(null);
                setReplacementId("");
                setQuery("");
              }}>
                <option value="">{t("libraryExtra.choosePlaylist")}</option>
                {available.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
              </select>
            </label>
            {playlist && <label>
              {t("libraryExtra.missingEntry")}
              <select value={entryIndex ?? ""} onChange={(event) => {
                const index = event.currentTarget.value === "" ? null : Number(event.currentTarget.value);
                const path = missingEntries.find((item) => item.index === index)?.path;
                setEntryIndex(index);
                setReplacementId("");
                setQuery(path?.split("/").pop()?.replace(/\.[^.]+$/, "") ?? "");
              }}>
                <option value="">{t("libraryExtra.chooseEntry")}</option>
                {missingEntries.map(({ index, path }) => <option key={index} value={index}>{index + 1}. {path}</option>)}
              </select>
            </label>}
            {entry && <>
              <label>
                {t("libraryExtra.findReplacement")}
                <Input
                  data-keyboard-scope="text"
                  onChange={(event) => { setQuery(event.currentTarget.value); setReplacementId(""); }}
                  type="search"
                  value={query}
                />
              </label>
              <label>
                {t("libraryExtra.replacement")}
                <select value={replacementId} onChange={(event) => setReplacementId(event.currentTarget.value)}>
                  <option value="">{t("libraryExtra.chooseTrack")}</option>
                  {candidates.map(({ track }) => <option key={track.id} value={track.id}>{track.title} · {track.artist} · {track.filePath}</option>)}
                </select>
              </label>
            </>}
          </div>
          <Button
            disabled={busy || !playlist || !entry || !replacementId}
            onClick={() => void run(async () => {
              if (!playlist || !entry) return;
              await relinkPlaylistTrack({
                playlistId,
                originalIndex: entry.index,
                originalPath: entry.path,
                replacementId,
              });
              setEntryIndex(null);
              setReplacementId("");
              setQuery("");
              await onRefresh();
              return t("libraryExtra.relinked");
            })}
            type="button"
            variant="outline"
          >
            {t("libraryExtra.applyRelink")}
          </Button>
        </>
      )}
    </section>
  );
}
