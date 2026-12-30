import { useState } from "react";
import type { TFunction } from "@/types/app";
import {
  listDeletedPlaylists,
  restoreDeletedPlaylist,
  type DeletedPlaylist,
} from "../infrastructure/tauriLibraryRepository";

export function PlaylistRecovery({ onRefresh, t }: { onRefresh: () => Promise<void>; t: TFunction }) {
  const [deleted, setDeleted] = useState<DeletedPlaylist[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function refresh() {
    setBusy(true);
    setFailed(false);
    try {
      setDeleted(await listDeletedPlaylists());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  async function restore(archiveId: string) {
    setBusy(true);
    setFailed(false);
    try {
      await restoreDeletedPlaylist(archiveId);
      await onRefresh();
      setDeleted(await listDeletedPlaylists());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="playlist-recovery" onToggle={(event) => {
      if (event.currentTarget.open) void refresh();
    }}>
      <summary>{t("playlists.recentlyDeleted")}</summary>
      <button disabled={busy} onClick={() => void refresh()} type="button">{t("playlists.reload")}</button>
      {failed ? <p role="status">{t("playlists.restoreFailed")}</p> : null}
      {!busy && deleted.length === 0 ? <p>{t("playlists.noDeleted")}</p> : null}
      <ul>
        {deleted.map((playlist) => (
          <li key={playlist.archiveId}>
            <span>{playlist.name} · {t("playlists.trackCount", { count: playlist.trackCount })}</span>
            <button disabled={busy} onClick={() => void restore(playlist.archiveId)} type="button">
              {t("playlists.restore")}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}
