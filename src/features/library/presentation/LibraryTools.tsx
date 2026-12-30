import { listen } from "@tauri-apps/api/event";
import { BookOpen, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { type TranslationKey, translationKeys } from "@/i18n";
import { hasRealBackend, isTauriRuntime } from "@/lib/backend";
import { toI18nError } from "@/lib/libraryUtils";
import type { TFunction } from "@/types/app";
import type { Album, EntityId, Playlist } from "@/types/audio";
import { makeLibraryTracks, type HistorySnapshot, type LibraryManagementSnapshot } from "../domain/libraryManagement";
import type { SoundProfile } from "@/features/discovery/mix";
import type { SoundProfileUpdated } from "@/features/discovery/soundAnalysis";
import { loadLibraryManagement, loadSoundProfiles, undoBulkTags, type BulkTagResult } from "../infrastructure/libraryManagementBridge";
import { LibraryBrowsePanel } from "./LibraryBrowsePanel";
import { LibraryFilesPanel } from "./LibraryFilesPanel";
import "./libraryTools.css";

const emptySnapshot: LibraryManagementSnapshot = { autoUpdate: false, catalog: {}, smartPlaylists: [], sidecarLyrics: [], history: { enabled: true, stats: {} } };

export type LibraryToolsProps = {
  albums: Album[];
  playlists: Playlist[];
  libraryPath: string | null;
  t: TFunction;
  onPlay: (ids: EntityId[], name: string) => void | Promise<void>;
  onRefresh: () => void | Promise<void>;
};

export type RunLibraryAction = (action: () => Promise<string | undefined>) => Promise<void>;

export function LibraryChangedListener({ onRefresh }: Pick<LibraryToolsProps, "onRefresh">) {
  const refresh = useRef(onRefresh);
  refresh.current = onRefresh;
  useEffect(() => {
    if (!isTauriRuntime || !hasRealBackend) return;
    let disposed = false;
    const listener = listen("musical-library-auto-updated", () => {
      if (!disposed) void refresh.current();
    });
    void listener.catch(console.error);
    return () => {
      disposed = true;
      void listener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
  return null;
}

export function LibraryTools({ albums, playlists, libraryPath, t, onPlay, onRefresh }: LibraryToolsProps) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<"browse" | "files">("browse");
  const [snapshot, setSnapshot] = useState(emptySnapshot);
  const [snapshotRoot, setSnapshotRoot] = useState<string | null>(null);
  const [profiles, setProfiles] = useState(new Map<string, SoundProfile>());
  const [profilesRoot, setProfilesRoot] = useState<string | null>(null);
  const [dataRevision, setDataRevision] = useState(0);
  const [loading, setLoading] = useState(false);
  const [tagUndo, setTagUndo] = useState<{
    root: string | null;
    files: BulkTagResult["undoFiles"];
    failures: BulkTagResult["failedFiles"];
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const actionInProgress = useRef(false);
  const localUpdates = useRef(0);
  const profileEvents = useRef(new Map<string, SoundProfile>());
  const pendingProfiles = useRef(new Map<string, SoundProfile>());
  const profileFlush = useRef<ReturnType<typeof setTimeout> | null>(null);
  const profileLoadInFlight = useRef(false);
  const dialogTitle = useId();

  function formatError(caught: unknown) {
    const text = String(caught);
    if ((translationKeys as readonly string[]).includes(text)) return t(text as TranslationKey);
    const translated = toI18nError(caught);
    return t(translated.key, translated.values);
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (open && dialog && !dialog.open) dialog.showModal();
  }, [open]);

  useEffect(() => {
    if (!open || !isTauriRuntime || !hasRealBackend) return;
    let cancelled = false;
    const version = localUpdates.current;
    setLoading(true);
    void loadLibraryManagement()
      .then((result) => {
        if (!cancelled && version === localUpdates.current) {
          setSnapshot(result);
          setSnapshotRoot(libraryPath);
        }
      })
      .catch((caught: unknown) => {
        if (!cancelled) setError(formatError(caught));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, albums, libraryPath, dataRevision]);

  useEffect(() => {
    if (!open || !libraryPath || !isTauriRuntime || !hasRealBackend) return;
    let cancelled = false;
    profileLoadInFlight.current = true;
    profileEvents.current.clear();
    void loadSoundProfiles().then((all) => {
      if (!cancelled) {
        const next = new Map(all.map((profile) => [profile.id, profile]));
        for (const [id, profile] of profileEvents.current) next.set(id, profile);
        profileEvents.current.clear();
        pendingProfiles.current.clear();
        if (profileFlush.current !== null) clearTimeout(profileFlush.current);
        profileFlush.current = null;
        setProfiles(next);
        setProfilesRoot(libraryPath);
      }
    }).catch((caught: unknown) => {
      if (!cancelled) setError(formatError(caught));
    }).finally(() => {
      if (!cancelled) profileLoadInFlight.current = false;
    });
    return () => { cancelled = true; profileLoadInFlight.current = false; };
  }, [open, libraryPath, albums]);

  useEffect(() => {
    if (!open || !libraryPath || !isTauriRuntime) return;
    const historyListener = listen("musical-listening-history-changed", () => setDataRevision((value) => value + 1));
    const profileListener = listen<SoundProfileUpdated>("musical-sound-profile-updated", ({ payload }) => {
      if (payload.libraryPath !== libraryPath || !payload.profile?.id) return;
      const { profile } = payload;
      if (profileLoadInFlight.current) profileEvents.current.set(profile.id, profile);
      pendingProfiles.current.set(profile.id, profile);
      if (profileFlush.current !== null) return;
      profileFlush.current = setTimeout(() => {
        profileFlush.current = null;
        const changes = pendingProfiles.current;
        pendingProfiles.current = new Map();
        setProfiles((previous) => {
          const next = new Map(previous);
          for (const [id, updated] of changes) next.set(id, updated);
          return next;
        });
        setProfilesRoot(libraryPath);
      }, 250);
    });
    void historyListener.catch(console.error);
    void profileListener.catch(console.error);
    return () => {
      if (profileFlush.current !== null) clearTimeout(profileFlush.current);
      profileFlush.current = null;
      pendingProfiles.current.clear();
      void historyListener.then((unlisten) => unlisten()).catch(() => {});
      void profileListener.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [open, libraryPath]);

  const currentSnapshot = snapshotRoot === libraryPath ? snapshot : emptySnapshot;
  const tracks = useMemo(
    () => makeLibraryTracks(albums, currentSnapshot.catalog, currentSnapshot.sidecarLyrics,
      currentSnapshot.history, profilesRoot === libraryPath ? profiles : new Map()),
    [albums, currentSnapshot.catalog, currentSnapshot.sidecarLyrics, currentSnapshot.history, profiles, profilesRoot, libraryPath],
  );

  const run: RunLibraryAction = async (action) => {
    if (actionInProgress.current) return;
    actionInProgress.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await action();
      if (result !== undefined) setMessage(result);
    } catch (caught) {
      setError(formatError(caught));
    } finally {
      actionInProgress.current = false;
      setBusy(false);
    }
  };

  function updateSnapshot(patch: Partial<LibraryManagementSnapshot>) {
    localUpdates.current += 1;
    setSnapshot((previous) => ({ ...(snapshotRoot === libraryPath ? previous : emptySnapshot), ...patch }));
    setSnapshotRoot(libraryPath);
  }

  const canEdit = Boolean(libraryPath) && isTauriRuntime && hasRealBackend;

  return (
    <>
      <LibraryChangedListener onRefresh={onRefresh} />
      <Button
        className="library-tools-trigger"
        onClick={() => {
          setError("");
          setMessage("");
          setOpen(true);
        }}
        type="button"
        variant="outline"
      >
        <BookOpen />{t("libraryExtra.title")}
      </Button>
      <dialog
        aria-labelledby={dialogTitle}
        className="library-tools-dialog"
        onCancel={(event) => { if (busy) event.preventDefault(); }}
        onClose={() => { setOpen(false); setTagUndo(null); }}
        ref={dialogRef}
      >
        <header className="track-detail-header">
          <h2 id={dialogTitle}>{t("libraryExtra.title")}</h2>
          <Button
            aria-label={t("libraryExtra.close")}
            className="icon-button"
            disabled={busy}
            onClick={() => dialogRef.current?.close()}
            type="button"
            variant="outline"
          >
            <X />
          </Button>
        </header>
        <div className="library-tools-tabs">
          <Button aria-pressed={tab === "browse"} onClick={() => setTab("browse")} type="button" variant={tab === "browse" ? "default" : "outline"}>
            {t("libraryExtra.browse")}
          </Button>
          <Button aria-pressed={tab === "files"} onClick={() => setTab("files")} type="button" variant={tab === "files" ? "default" : "outline"}>
            {t("libraryExtra.files")}
          </Button>
        </div>
        {open && (
          <div className="library-tools-body" aria-busy={busy || loading}>
            {canEdit && tagUndo && tagUndo.root === libraryPath && (
              <div className="library-tools-controls">
                {tagUndo.files.length > 0 && (
                  <Button disabled={busy || loading} onClick={() => void run(async () => {
                    const result = await undoBulkTags(tagUndo.files);
                    setTagUndo({ root: libraryPath, files: result.undoFiles, failures: result.failedFiles });
                    if (result.updatedFiles > 0) await onRefresh();
                    return t("libraryExtra.undoTagResult", { restored: result.updatedFiles, failed: result.failedFiles.length });
                  })} type="button" variant="outline">
                    {t("libraryExtra.undoBulkTags", { count: tagUndo.files.length })}
                  </Button>
                )}
                {tagUndo.failures.length > 0 && (
                  <ul>{tagUndo.failures.map(({ filePath, reason }) => <li key={filePath}>{filePath} · {reason}</li>)}</ul>
                )}
              </div>
            )}
            {tab === "browse" ? (
              <LibraryBrowsePanel
                key={libraryPath}
                tracks={tracks}
                playlists={currentSnapshot.smartPlaylists}
                canEdit={canEdit}
                busy={busy || loading}
                onPlay={onPlay}
                onRefresh={onRefresh}
                onUndoAvailable={(files) => setTagUndo({ root: libraryPath, files, failures: [] })}
                onUpdatePlaylists={(smartPlaylists) => updateSnapshot({ smartPlaylists })}
                onUpdateHistory={(history: HistorySnapshot) => updateSnapshot({ history })}
                history={currentSnapshot.history}
                historyRevision={dataRevision}
                run={run}
                t={t}
              />
            ) : (
              <LibraryFilesPanel
                key={libraryPath}
                autoUpdate={currentSnapshot.autoUpdate}
                busy={busy || loading}
                canEdit={canEdit}
                canSetAutoUpdate={isTauriRuntime && hasRealBackend}
                onRefresh={onRefresh}
                onUpdateAutoUpdate={(autoUpdate) => updateSnapshot({ autoUpdate })}
                playlists={playlists}
                run={run}
                tracks={tracks}
                t={t}
              />
            )}
          </div>
        )}
        {error && <p className="library-tools-feedback" role="alert">{error}</p>}
        {message && <p className="library-tools-feedback" role="status">{message}</p>}
      </dialog>
    </>
  );
}
