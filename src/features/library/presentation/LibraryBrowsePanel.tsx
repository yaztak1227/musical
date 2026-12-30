import { confirm } from "@tauri-apps/plugin-dialog";
import { ChevronLeft, ChevronRight, Heart, Play } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { EntityId } from "@/types/audio";
import {
  emptySmartRules,
  visibleLibraryTracks,
  type HistoryEntry,
  type HistorySnapshot,
  type LibraryTrack,
  type LibraryView,
  type SmartPlaylist,
  type SmartRules,
} from "../domain/libraryManagement";
import { type BulkTagPreviewRow, clearListeningHistory, deleteSmartPlaylist, loadListeningHistoryOnDay, saveSmartPlaylist, setListeningHistoryEnabled } from "../infrastructure/libraryManagementBridge";
import { BulkTagEditor } from "./BulkTagEditor";
import type { LibraryToolsProps, RunLibraryAction } from "./LibraryTools";

const viewModes = ["all", "recent", "history", "duplicates", "missingMetadata", "missingArtwork", "missingLyrics"] as const;
const pageSize = 50;
const minuteMs = 60_000;

type Props = Pick<LibraryToolsProps, "onPlay" | "onRefresh" | "t"> & {
  tracks: LibraryTrack[];
  playlists: SmartPlaylist[];
  canEdit: boolean;
  busy: boolean;
  onUpdatePlaylists: (playlists: SmartPlaylist[]) => void;
  history: HistorySnapshot;
  historyRevision: number;
  onUpdateHistory: (history: HistorySnapshot) => void;
  onUndoAvailable: (files: BulkTagPreviewRow[]) => void;
  run: RunLibraryAction;
};

export function LibraryBrowsePanel({ tracks, playlists, canEdit, busy, onPlay, onRefresh, onUpdatePlaylists, history, historyRevision, onUpdateHistory, onUndoAvailable, run, t }: Props) {
  const [rules, setRules] = useState<SmartRules>(emptySmartRules);
  const [view, setView] = useState<LibraryView>("all");
  const [query, setQuery] = useState("");
  const [activeSmartId, setActiveSmartId] = useState("");
  const [name, setName] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Set<EntityId>>(new Set());
  const [now, setNow] = useState(Date.now);
  const [historyDate, setHistoryDate] = useState("");
  const [dayEntries, setDayEntries] = useState<HistoryEntry[] | null>(null);

  useEffect(() => {
    if (rules.addedWithinDays === null && rules.playbackStatus !== "notWithin30Days") return;
    const timer = window.setInterval(() => setNow(Date.now()), minuteMs);
    return () => window.clearInterval(timer);
  }, [rules.addedWithinDays, rules.playbackStatus]);

  useEffect(() => {
    if (view !== "history" || !historyDate || !canEdit) {
      setDayEntries(null);
      return;
    }
    const start = new Date(`${historyDate}T00:00:00`);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    let cancelled = false;
    setDayEntries(null);
    void loadListeningHistoryOnDay(start.getTime(), end.getTime())
      .then((entries) => { if (!cancelled) setDayEntries(entries); })
      .catch(() => { if (!cancelled) setDayEntries([]); });
    return () => { cancelled = true; };
  }, [canEdit, historyDate, historyRevision, view]);

  const { artists, genres, decades } = useMemo(() => {
    const artistValues = new Set<string>();
    const genreValues = new Set<string>();
    const decadeValues = new Set<number>();
    for (const row of tracks) {
      if (row.track.artist) artistValues.add(row.track.artist);
      if (row.genre) genreValues.add(row.genre);
      if (row.year !== null) decadeValues.add(Math.floor(row.year / 10) * 10);
    }
    return {
      artists: Array.from(artistValues).sort((left, right) => left.localeCompare(right)),
      genres: Array.from(genreValues).sort((left, right) => left.localeCompare(right)),
      decades: Array.from(decadeValues).sort((left, right) => right - left),
    };
  }, [tracks]);

  const results = useMemo(() => {
    const matching = visibleLibraryTracks(tracks, rules, view, query, now);
    if (view !== "history" || !historyDate) return matching;
    const played = new Map<string, number>();
    for (const entry of dayEntries ?? []) {
      if (!played.has(entry.trackId)) played.set(entry.trackId, entry.playedAt);
    }
    return visibleLibraryTracks(tracks, rules, "all", query, now)
      .filter(({ track }) => played.has(String(track.id)))
      .sort((left, right) => played.get(String(right.track.id))! - played.get(String(left.track.id))!);
  }, [tracks, query, rules, view, now, historyDate, dayEntries]);
  const historyTimes = useMemo(() => {
    const times = new Map<string, number>();
    for (const entry of dayEntries ?? []) {
      if (!times.has(entry.trackId)) times.set(entry.trackId, entry.playedAt);
    }
    return times;
  }, [dayEntries]);
  const unanalyzedCount = useMemo(() => tracks.filter((row) => !row.soundProfile).length, [tracks]);
  const invalidRanges = (rules.minBpm !== null && rules.maxBpm !== null && rules.minBpm > rules.maxBpm)
    || (rules.minEnergy !== null && rules.maxEnergy !== null && rules.minEnergy > rules.maxEnergy);
  const pageCount = Math.max(1, Math.ceil(results.length / pageSize));
  const currentPage = Math.min(page, pageCount - 1);
  const pageRows = results.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const playableIds = results.map(({ track }) => track.id);
  const selectedTracks = tracks.filter(({ track }) => selected.has(track.id));
  const allPageSelected = pageRows.length > 0 && pageRows.every(({ track }) => selected.has(track.id));

  function updateRule<K extends keyof SmartRules>(key: K, value: SmartRules[K]) {
    setRules((previous) => ({ ...previous, [key]: value }));
    setPage(0);
  }

  function loadSmartPlaylist(id: string) {
    const playlist = playlists.find((item) => item.id === id);
    setActiveSmartId(playlist?.id ?? "");
    setName(playlist?.name ?? "");
    setRules(playlist?.rules ?? emptySmartRules);
    setView("all");
    setQuery("");
    setPage(0);
    setNow(Date.now());
  }

  function toggleSelected(ids: EntityId[], isSelected: boolean) {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (isSelected) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function play(ids: EntityId[], playlistName: string) {
    void run(async () => {
      await onPlay(ids, playlistName);
      return undefined;
    });
  }

  return (
    <>
      <div className="library-tools-controls">
        <label>
          {t("libraryExtra.view")}
          <select value={view} onChange={(event) => { setView(event.currentTarget.value as LibraryView); setPage(0); }}>
            {viewModes.map((mode) => <option key={mode} value={mode}>{t(`libraryExtra.${mode}`)}</option>)}
          </select>
        </label>
        <label>
          {t("libraryExtra.search")}
          <Input data-keyboard-scope="text" type="search" value={query} onChange={(event) => { setQuery(event.currentTarget.value); setPage(0); }} />
        </label>
        <label>
          {t("libraryExtra.artist")}
          <select value={rules.artist} onChange={(event) => updateRule("artist", event.currentTarget.value)}>
            <option value="">{t("libraryExtra.any")}</option>
            {rules.artist && !artists.includes(rules.artist) && <option value={rules.artist}>{rules.artist}</option>}
            {artists.map((artist) => <option key={artist}>{artist}</option>)}
          </select>
        </label>
        <label>
          {t("libraryExtra.genre")}
          <select value={rules.genre} onChange={(event) => updateRule("genre", event.currentTarget.value)}>
            <option value="">{t("libraryExtra.any")}</option>
            {rules.genre && !genres.includes(rules.genre) && <option value={rules.genre}>{rules.genre}</option>}
            {genres.map((genre) => <option key={genre}>{genre}</option>)}
          </select>
        </label>
        <label>
          {t("libraryExtra.decade")}
          <select value={rules.decade ?? ""} onChange={(event) => updateRule("decade", event.currentTarget.value === "" ? null : Number(event.currentTarget.value))}>
            <option value="">{t("libraryExtra.any")}</option>
            {rules.decade !== null && !decades.includes(rules.decade) && <option value={rules.decade}>{t("libraryExtra.decadeValue", { year: rules.decade })}</option>}
            {decades.map((decade) => <option key={decade} value={decade}>{t("libraryExtra.decadeValue", { year: decade })}</option>)}
          </select>
        </label>
        <label>
          {t("libraryExtra.minimumRating")}
          <select value={rules.minimumRating ?? ""} onChange={(event) => updateRule("minimumRating", Number(event.currentTarget.value) || null)}>
            <option value="">{t("libraryExtra.any")}</option>
            {[1, 2, 3, 4, 5].map((rating) => <option key={rating} value={rating}>{rating} ★</option>)}
          </select>
        </label>
        <label>
          {t("libraryExtra.addedWithinDays")}
          <select value={rules.addedWithinDays ?? ""} onChange={(event) => { setNow(Date.now()); updateRule("addedWithinDays", Number(event.currentTarget.value) || null); }}>
            <option value="">{t("libraryExtra.any")}</option>
            {[...new Set([7, 30, 90, 365, ...(rules.addedWithinDays === null ? [] : [rules.addedWithinDays])])]
              .sort((left, right) => left - right)
              .map((days) => <option key={days} value={days}>{t("libraryExtra.days", { count: days })}</option>)}
          </select>
        </label>
        <label>
          {t("libraryExtra.playbackStatus")}
          <select value={rules.playbackStatus} onChange={(event) => { setNow(Date.now()); updateRule("playbackStatus", event.currentTarget.value as SmartRules["playbackStatus"]); }}>
            <option value="any">{t("libraryExtra.any")}</option>
            <option value="unplayed">{t("libraryExtra.unplayed")}</option>
            <option value="notWithin30Days">{t("libraryExtra.notWithin30Days")}</option>
          </select>
        </label>
        <label>
          {t("libraryExtra.analysisStatus")}
          <select value={rules.analysisStatus} onChange={(event) => updateRule("analysisStatus", event.currentTarget.value as SmartRules["analysisStatus"])}>
            <option value="any">{t("libraryExtra.any")}</option>
            <option value="analyzed">{t("libraryExtra.analyzed")}</option>
            <option value="unanalyzed">{t("libraryExtra.unanalyzed")}</option>
          </select>
        </label>
        <label>
          {t("libraryExtra.minBpm")}
          <Input type="number" min={40} max={240} step={1} value={rules.minBpm ?? ""} onChange={(event) => updateRule("minBpm", event.currentTarget.value === "" ? null : Math.round(Number(event.currentTarget.value)))} />
        </label>
        <label>
          {t("libraryExtra.maxBpm")}
          <Input type="number" min={40} max={240} step={1} value={rules.maxBpm ?? ""} onChange={(event) => updateRule("maxBpm", event.currentTarget.value === "" ? null : Math.round(Number(event.currentTarget.value)))} />
        </label>
        <label>
          {t("libraryExtra.minEnergy")}
          <Input type="number" min={0} max={100} step={1} value={rules.minEnergy === null ? "" : Math.round(rules.minEnergy * 100)} onChange={(event) => updateRule("minEnergy", event.currentTarget.value === "" ? null : Number(event.currentTarget.value) / 100)} />
        </label>
        <label>
          {t("libraryExtra.maxEnergy")}
          <Input type="number" min={0} max={100} step={1} value={rules.maxEnergy === null ? "" : Math.round(rules.maxEnergy * 100)} onChange={(event) => updateRule("maxEnergy", event.currentTarget.value === "" ? null : Number(event.currentTarget.value) / 100)} />
        </label>
        <label className="library-tools-check">
          <input type="checkbox" checked={rules.favoritesOnly} onChange={(event) => updateRule("favoritesOnly", event.currentTarget.checked)} />
          {t("libraryExtra.favoritesOnly")}
        </label>
      </div>
      <small>{t("libraryExtra.unanalyzedCount", { count: unanalyzedCount })}</small>
      {view === "history" && <div className="library-tools-actions">
        <label>{t("libraryExtra.historyDate")}
          <Input type="date" value={historyDate} onChange={(event) => { setHistoryDate(event.currentTarget.value); setPage(0); }} />
        </label>
        {historyDate && <Button type="button" variant="ghost" onClick={() => setHistoryDate("")}>{t("libraryExtra.allDates")}</Button>}
        {historyDate && dayEntries === null && <span role="status">{t("libraryExtra.loadingHistory")}</span>}
      </div>}

      <details className="library-tools-section">
        <summary>{t("libraryExtra.historySettings")}</summary>
        <div className="library-tools-actions">
          <label className="library-tools-check">
            <input type="checkbox" checked={history.enabled} disabled={busy || !canEdit} onChange={(event) => {
              const enabled = event.currentTarget.checked;
              void run(async () => {
                await setListeningHistoryEnabled(enabled);
                onUpdateHistory({ ...history, enabled });
                return enabled ? t("libraryExtra.historyEnabled") : t("libraryExtra.historyPaused");
              });
            }} />
            {t("libraryExtra.recordHistory")}
          </label>
          <Button type="button" variant="outline" disabled={busy || !canEdit || !Object.keys(history.stats).length}
            onClick={() => void run(async () => {
              if (!await confirm(t("libraryExtra.clearHistoryConfirm"), { kind: "warning" })) return;
              await clearListeningHistory();
              onUpdateHistory({ ...history, stats: {} });
              setDayEntries([]);
              return t("libraryExtra.historyCleared");
            })}>{t("libraryExtra.clearHistory")}</Button>
        </div>
      </details>

      <details className="library-tools-section" open={playlists.length > 0 || undefined}>
        <summary>{t("libraryExtra.smartPlaylists")}</summary>
        <div className="library-tools-controls">
          <label>
            {t("libraryExtra.smartPlaylists")}
            <select value={activeSmartId} onChange={(event) => loadSmartPlaylist(event.currentTarget.value)}>
              <option value="">{t("libraryExtra.newSmartPlaylist")}</option>
              {playlists.map((playlist) => <option key={playlist.id} value={playlist.id}>{playlist.name}</option>)}
            </select>
          </label>
          <label>
            {t("libraryExtra.name")}
            <Input data-keyboard-scope="text" value={name} maxLength={200} onChange={(event) => setName(event.currentTarget.value)} />
          </label>
        </div>
        <div className="library-tools-actions">
          <Button
            disabled={busy || !canEdit || !name.trim() || invalidRanges
              || rules.minBpm !== null && (rules.minBpm < 40 || rules.minBpm > 240)
              || rules.maxBpm !== null && (rules.maxBpm < 40 || rules.maxBpm > 240)
              || rules.minEnergy !== null && (rules.minEnergy < 0 || rules.minEnergy > 1)
              || rules.maxEnergy !== null && (rules.maxEnergy < 0 || rules.maxEnergy > 1)}
            onClick={() => void run(async () => {
              const next = await saveSmartPlaylist({ id: activeSmartId, name, rules });
              onUpdatePlaylists(next);
              setActiveSmartId(activeSmartId || next[next.length - 1]?.id || "");
              return t("libraryExtra.smartSaved");
            })}
            type="button"
            variant="outline"
          >
            {t("libraryExtra.saveRules")}
          </Button>
          {activeSmartId && <Button
            disabled={busy || !canEdit}
            onClick={() => void run(async () => {
              if (!await confirm(t("libraryExtra.deleteSmartConfirm", { name }), { kind: "warning" })) return;
              onUpdatePlaylists(await deleteSmartPlaylist(activeSmartId));
              loadSmartPlaylist("");
              return t("libraryExtra.smartDeleted");
            })}
            type="button"
            variant="outline"
          >
            {t("libraryExtra.deleteSmart")}
          </Button>}
        </div>
      </details>

      <div className="library-tools-actions">
        <Button disabled={busy || !playableIds.length} onClick={() => play(playableIds, name || t(`libraryExtra.${view}`))} type="button">
          <Play />{t("libraryExtra.playResults")}
        </Button>
        <span role="status">{t("libraryExtra.results", { count: results.length })}</span>
        {canEdit && pageRows.length > 0 && (
          <label className="library-tools-check">
            <input type="checkbox" checked={allPageSelected} onChange={(event) => toggleSelected(pageRows.map(({ track }) => track.id), event.currentTarget.checked)} />
            {t("libraryExtra.selectPage")}
          </label>
        )}
        {selectedTracks.length > 0 && (
          <Button onClick={() => setSelected(new Set())} variant="ghost" type="button">
            {t("libraryExtra.clearSelection", { count: selectedTracks.length })}
          </Button>
        )}
      </div>

      <ul className="library-tools-tracks" aria-label={t("libraryExtra.trackResults")}>
        {pageRows.map(({ track, albumTitle, addedAt, playCount, lastPlayedAt, soundProfile }) => (
          <li key={track.id}>
            {canEdit && <input
              aria-label={t("libraryExtra.selectTrack", { title: track.title })}
              checked={selected.has(track.id)}
              onChange={(event) => toggleSelected([track.id], event.currentTarget.checked)}
              type="checkbox"
            />}
            <div className="library-tools-track" title={view === "duplicates" ? track.filePath : undefined}>
              <strong>{track.title}</strong>
              <small>{track.artist} · {albumTitle}</small>
              {view === "duplicates" && <small>{track.filePath}</small>}
              <small>{soundProfile
                ? t("libraryExtra.soundValues", { bpm: soundProfile.bpm ?? "—", energy: Math.round(soundProfile.energy * 100) })
                : t("libraryExtra.unanalyzed")}</small>
            </div>
            {view === "recent" && addedAt !== null && <time dateTime={new Date(addedAt).toISOString()}>{new Date(addedAt).toLocaleDateString()}</time>}
            {view === "history" && lastPlayedAt !== null && <span>
              <time dateTime={new Date(historyTimes.get(String(track.id)) ?? lastPlayedAt).toISOString()}>{new Date(historyTimes.get(String(track.id)) ?? lastPlayedAt).toLocaleString()}</time>
              <small>{t("libraryExtra.playCount", { count: playCount })}</small>
            </span>}
            {track.isFavorite && <Heart size={15} aria-label={t("libraryExtra.favorite")} />}
            {track.rating != null && <span>{track.rating} ★</span>}
            <Button
              aria-label={t("libraryExtra.playTrack", { title: track.title })}
              className="icon-button"
              disabled={busy}
              onClick={() => play([track.id], track.title)}
              type="button"
              variant="ghost"
            >
              <Play />
            </Button>
          </li>
        ))}
      </ul>
      {results.length === 0 && !(view === "history" && historyDate && dayEntries === null) && <p>{t("libraryExtra.noResults")}</p>}
      {pageCount > 1 && <div className="library-tools-actions">
        <Button aria-label={t("libraryExtra.previousPage")} disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} type="button" variant="outline"><ChevronLeft /></Button>
        <span>{t("libraryExtra.page", { page: currentPage + 1, total: pageCount })}</span>
        <Button aria-label={t("libraryExtra.nextPage")} disabled={currentPage + 1 === pageCount} onClick={() => setPage(currentPage + 1)} type="button" variant="outline"><ChevronRight /></Button>
      </div>}
      {selectedTracks.length > 0 && canEdit && (
        <BulkTagEditor disabled={busy} rows={selectedTracks} onUndoAvailable={onUndoAvailable} onRefresh={onRefresh} run={run} t={t} />
      )}
    </>
  );
}
