import { useEffect, useMemo, useState } from "react";
import { AudioLines, ListMusic, Pause, Play, RotateCcw, RotateCw, SkipBack, SkipForward, Volume2 } from "lucide-react";
import { getInitialLocale, translate } from "../../i18n";
import { getRemotePlayerState, localApiRequest, sendRemotePlayerCommand, type RemotePlayerCommandType, type RemotePlayerState } from "../../lib/backend";
import { getArtworkSrc } from "../../lib/libraryUtils";
import type { LibrarySnapshot } from "../../types/audio";
import { getActiveQueueIndex } from "../playback/domain/playbackQueue";

function timeLabel(seconds: number) {
  const absoluteSeconds = Math.max(0, Math.floor(seconds));
  return `${Math.floor(absoluteSeconds / 60)}:${String(absoluteSeconds % 60).padStart(2, "0")}`;
}

export function PhoneRemote() {
  const [locale] = useState(getInitialLocale);
  const [state, setState] = useState<RemotePlayerState | null>(null);
  const [library, setLibrary] = useState<LibrarySnapshot | null>(null);
  const [connected, setConnected] = useState<boolean | null>(null);
  const [commandError, setCommandError] = useState(false);
  const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
  const [seekDraft, setSeekDraft] = useState<number | null>(null);
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const tracks = useMemo(() => new Map(library?.albums.flatMap((album) => album.tracks.map((track) => [String(track.id), { album, track }] as const))), [library]);
  const current = tracks.get(String(state?.currentTrackId));
  const artwork = current ? getArtworkSrc(current.album) : null;
  const duration = current?.track.durationSeconds ?? 0;
  const position = Math.min(seekDraft ?? state?.currentTime ?? 0, duration || Infinity);
  const currentQueueIndex = state
    ? getActiveQueueIndex(state.queueTrackIds, state.currentTrackId, state.queueIndex ?? null)
    : -1;

  useEffect(() => {
    let active = true;
    let reading = false;
    async function sync() {
      if (reading) return;
      reading = true;
      try {
        const response = await getRemotePlayerState();
        if (active) {
          setState(response.state);
          setConnected(Boolean(response.state));
        }
      } catch {
        if (active) setConnected(false);
      } finally {
        reading = false;
      }
    }
    void sync();
    const timer = window.setInterval(() => void sync(), 1_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    async function refresh() {
      try {
        const snapshot = await localApiRequest<LibrarySnapshot>("/api/library_snapshot", { signal: abort.signal });
        if (!abort.signal.aborted) setLibrary(snapshot);
      } catch {
        // Transport controls are available while library metadata reloads.
      }
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 30_000);
    return () => {
      abort.abort();
      window.clearInterval(timer);
    };
  }, []);

  async function command(type: RemotePlayerCommandType, payload?: Record<string, unknown>) {
    try {
      setCommandError(false);
      await sendRemotePlayerCommand(type, payload);
    } catch {
      setCommandError(true);
    }
  }

  function commitSeek() {
    if (seekDraft === null) return;
    void command("seek", { time: seekDraft });
    setSeekDraft(null);
  }

  function commitVolume() {
    if (volumeDraft === null) return;
    void command("set-volume", { volume: volumeDraft });
    setVolumeDraft(null);
  }

  return (
    <main className="phone-remote">
      <header className="phone-remote-header">
        <AudioLines aria-hidden="true" size={22} />
        <h1>{t("devicesExtra.phoneRemote")}</h1>
      </header>
      <section className="phone-remote-current" aria-label={t("tvDisplay.nowPlaying")}>
        <div className="phone-remote-cover">{artwork ? <img src={artwork} alt="" /> : <AudioLines aria-hidden="true" size={44} />}</div>
        <h2>{current?.track.title ?? t("data.unknownTrack")}</h2>
        {current?.track.artist ? <p>{current.track.artist}</p> : null}
      </section>
      {connected === false || commandError ? <p className="phone-remote-status" role="status">{t("devicesExtra.remoteUnavailable")}</p> : null}
      <details className="phone-remote-queue">
        <summary><ListMusic aria-hidden="true" size={21} /> {t("tvDisplay.queue")}</summary>
        <ol>
          {state?.queueTrackIds.map((id, index) => {
            const track = tracks.get(String(id))?.track;
            return <li key={`${id}-${index}`} aria-current={index === currentQueueIndex ? "true" : undefined}>{track?.title ?? t("data.unknownTrack")}</li>;
          })}
        </ol>
      </details>
      <section className="phone-remote-dock" aria-label={t("devicesExtra.playbackActions")}>
        <div className="phone-remote-seek">
          <input
            aria-label={t("tvDisplay.progress")} disabled={!connected || duration <= 0} type="range" min="0" max={duration || 1} step="0.1"
            value={Math.min(duration, position)} onChange={(event) => setSeekDraft(Number(event.target.value))}
            onPointerUp={commitSeek} onPointerCancel={() => setSeekDraft(null)} onKeyUp={commitSeek} onBlur={commitSeek}
          />
          <span>{timeLabel(position)}</span><span>{timeLabel(duration)}</span>
        </div>
        <div className="phone-remote-transport">
          <button disabled={!connected} type="button" aria-label={t("player.previous")} onClick={() => void command("previous")}><SkipBack /></button>
          <button disabled={!connected || !state?.currentTrackId} type="button" aria-label={t("tvDisplay.rewind")} onClick={() => void command("seek", { time: Math.max(0, position - 15) })}><RotateCcw /><small>15</small></button>
          <button disabled={!connected} className="phone-remote-play" type="button" aria-label={t(state?.isPlaying ? "tvDisplay.pause" : "tvDisplay.play")} onClick={() => void command(state?.isPlaying ? "pause" : "play")}>
            {state?.isPlaying ? <Pause /> : <Play />}
          </button>
          <button disabled={!connected || !state?.currentTrackId} type="button" aria-label={t("tvDisplay.forward")} onClick={() => void command("seek", { time: Math.min(duration || Infinity, position + 15) })}><RotateCw /><small>15</small></button>
          <button disabled={!connected} type="button" aria-label={t("player.next")} onClick={() => void command("next")}><SkipForward /></button>
        </div>
        <label className="phone-remote-volume">
          <Volume2 aria-hidden="true" size={20} />
          <input
            aria-label={t("player.volume")} disabled={!connected} type="range" min="0" max="1" step="0.01"
            value={volumeDraft ?? state?.volume ?? 0} onChange={(event) => setVolumeDraft(Number(event.target.value))}
            onPointerUp={commitVolume} onPointerCancel={() => setVolumeDraft(null)} onKeyUp={commitVolume} onBlur={commitVolume}
          />
        </label>
      </section>
    </main>
  );
}
