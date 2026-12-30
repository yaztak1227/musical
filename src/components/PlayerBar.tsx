import { type CSSProperties, type KeyboardEvent, type Ref, type RefObject, useEffect, useEffectEvent, useId, useImperativeHandle, useRef, useState } from "react";
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ListMusic, Maximize2, Minimize2, Pause, Play, Repeat, Repeat1, Shuffle, Trash2, Volume2, VolumeX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Toggle } from "@/components/ui/toggle";
import type { TranslationKey } from "@/i18n";
import type { EntityId, PlaybackSource, Track } from "@/types/audio";
import type { RepeatMode } from "@/types/app";
import { formatSeconds, formatTrackDuration, getTrackDurationSeconds } from "@/lib/formatUtils";
import { getAudioErrorMessage, getArtworkSrc, getPlaylistArtworkSrc, localizeLibraryText } from "@/lib/libraryUtils";
import type { PlaybackOptions } from "@/features/playback/infrastructure/playbackStorage";

type TFunction = (key: TranslationKey, values?: Record<string, string | number>) => string;

export type PlayerBarHandle = {
  getCurrentTime: () => number;
  getVolume: () => number;
  resetPosition: () => void;
  seekTo: (nextTime: number, source?: string) => void;
  setVolume: (nextVolume: number) => void;
  stepVolume: (delta: number) => void;
  toggleMute: () => void;
};

const developmentPerformanceMeasureLimit = 500_000;

type PlayerBarProps = {
  ref?: Ref<PlayerBarHandle>;
  audioRef: RefObject<HTMLAudioElement | null>;
  primaryAudioRef: RefObject<HTMLAudioElement | null>;
  secondaryAudioRef: RefObject<HTMLAudioElement | null>;
  currentTrack: Track | null;
  currentTrackIndex: number;
  initialVolume?: number;
  getScheduledPosition: () => number | null;
  getScheduledDuration: () => number | null;
  isScheduledPlayback: () => boolean;
  isMiniPlayer: boolean;
  isPlaying: boolean;
  isRemoteSynced: boolean;
  isShuffle: boolean;
  isTauriRuntime: boolean;
  playbackError: string | null;
  playbackGain: number;
  playbackOptions: PlaybackOptions;
  playbackSource: PlaybackSource | null;
  queueLength: number;
  queueTracks: Track[];
  repeatMode: RepeatMode;
  t: TFunction;
  onCycleRepeat: () => void;
  onEnded: () => void;
  onNextTrack: () => void;
  onPlaybackError: (message: string) => void;
  onPlaybackOptionsChange: (options: PlaybackOptions) => void;
  onPlayQueueTrack: (track: Track, index: number) => void;
  onMoveQueueTrack: (from: number, to: number) => void;
  onRemoveQueueTrack: (index: number) => void;
  onSaveQueue: (trackIds: EntityId[], name: string) => Promise<boolean>;
  onPreviousTrack: () => void;
  onSeek: (nextTime: number) => void;
  onSelectCurrentSource: () => void;
  onShuffleChange: (isShuffle: boolean) => void;
  onTogglePlayback: () => void;
  onToggleMiniPlayer: () => void;
  onSleepTimerChange: (minutes: number | "album" | null) => void;
  onScheduledSeek: (time: number) => void;
  onScheduledVolumeChange: (volume: number) => void;
  sleepTimer: { type: "time"; deadline: number; minutes: number } | { type: "album" } | null;
  onOpenVisualizer: () => void;
  onVolumeChange: (nextVolume: number) => void;
};

export function PlayerBar(
  {
    ref,
    audioRef,
    primaryAudioRef,
    secondaryAudioRef,
    currentTrack,
    currentTrackIndex,
    initialVolume = 0.85,
    getScheduledPosition,
    getScheduledDuration,
    isScheduledPlayback,
    isMiniPlayer,
    isPlaying,
    isRemoteSynced,
    isShuffle,
    isTauriRuntime,
    playbackError,
    playbackGain,
    playbackOptions,
    playbackSource,
    queueLength,
    queueTracks,
    repeatMode,
    t,
    onCycleRepeat,
    onEnded,
    onNextTrack,
    onPlaybackError,
    onPlaybackOptionsChange,
    onPlayQueueTrack,
    onMoveQueueTrack,
    onRemoveQueueTrack,
    onSaveQueue,
    onPreviousTrack,
    onSeek,
    onSelectCurrentSource,
    onShuffleChange,
    onTogglePlayback,
    onToggleMiniPlayer,
    onSleepTimerChange,
    onScheduledSeek,
    onScheduledVolumeChange,
    sleepTimer,
    onOpenVisualizer,
    onVolumeChange,
  }: PlayerBarProps,
) {
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const hasRequestedEndedRef = useRef(false);
  const pendingAudioSeek = useRef<number | null>(null);
  const draggedQueueIndex = useRef<number | null>(null);
  const lastTimeUpdateRef = useRef(0);
  const mobileOptionsDragStartRef = useRef<number | null>(null);
  const queueToggleRef = useRef<HTMLButtonElement>(null);
  const queuePopoverId = useId();
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() => getTrackDurationSeconds(currentTrack));
  const [isMobileOptionsOpen, setIsMobileOptionsOpen] = useState(false);
  const [isQueueHovered, setIsQueueHovered] = useState(false);
  const [isQueuePinnedOpen, setIsQueuePinnedOpen] = useState(false);
  const [queueSaveName, setQueueSaveName] = useState("");
  const [isSavingQueue, setIsSavingQueue] = useState(false);
  const [queueSaveStatus, setQueueSaveStatus] = useState<"saved" | "failed" | null>(null);
  const [volume, setVolume] = useState(initialVolume);
  const effectiveDuration = duration || getTrackDurationSeconds(currentTrack);
  const seekProgress = effectiveDuration > 0 ? Math.min(100, Math.max(0, (currentTime / effectiveDuration) * 100)) : 0;
  const currentSourceTitle = playbackSource?.type === "playlist"
    ? playbackSource.playlist.name
    : playbackSource?.type === "album"
      ? localizeLibraryText(playbackSource.album.title, t)
      : "";
  const currentArtworkSrc = playbackSource?.type === "playlist"
    ? getPlaylistArtworkSrc(playbackSource.playlist)
    : playbackSource?.type === "album"
      ? getArtworkSrc(playbackSource.album)
      : "";
  const currentSourceButtonLabel = playbackSource?.type === "playlist"
    ? t("player.showCurrentPlaylist", { playlist: playbackSource.playlist.name })
    : playbackSource?.type === "album"
      ? t("player.showCurrentAlbum", { album: currentSourceTitle })
      : t("player.nothingSelected");
  const isQueueOpen = isQueueHovered || isQueuePinnedOpen;
  const playerStyle = currentArtworkSrc
    ? ({ "--player-artwork-bg": `url("${currentArtworkSrc.replace(/"/g, '\\"')}")` } as CSSProperties)
    : undefined;

  function publishPosition(nextTime: number, nextDuration = durationRef.current) {
    const boundedDuration = Math.max(0, nextDuration);
    const boundedTime = Math.max(0, Math.min(nextTime, boundedDuration || nextTime));

    currentTimeRef.current = boundedTime;
    durationRef.current = boundedDuration;
    setCurrentTime(boundedTime);
    setDuration(boundedDuration);
  }

  function seekTo(nextTime: number, _source = "programmatic") {
    const audio = audioRef.current;
    const loadedDuration = audio && Number.isFinite(audio.duration) ? audio.duration : 0;
    const isDeferred = isTauriRuntime && currentTrack?.filePath && !loadedDuration;
    const boundedTime = Math.max(0, Math.min(nextTime, isDeferred ? nextTime : loadedDuration || effectiveDuration || nextTime));

    currentTimeRef.current = boundedTime;
    setCurrentTime(boundedTime);
    if (boundedTime < (loadedDuration || effectiveDuration)) hasRequestedEndedRef.current = false;

    onScheduledSeek(boundedTime);
    if (audio && isTauriRuntime && currentTrack?.filePath) {
      if (audio.readyState >= 1) audio.currentTime = boundedTime;
      else pendingAudioSeek.current = boundedTime;
    }
  }

  function changeVolume(nextVolume: number) {
    const boundedVolume = Math.min(1, Math.max(0, nextVolume));
    setVolume(boundedVolume);
    onScheduledVolumeChange(boundedVolume);
    if (audioRef.current) {
      audioRef.current.volume = boundedVolume * playbackGain;
    }
  }

  function resetPosition() {
    hasRequestedEndedRef.current = false;
    pendingAudioSeek.current = null;
    publishPosition(0, getTrackDurationSeconds(currentTrack));
  }

  function requestEnded() {
    if (hasRequestedEndedRef.current) return;
    hasRequestedEndedRef.current = true;
    onEnded();
  }

  function getAudioDuration(audio: HTMLAudioElement) {
    return Number.isFinite(audio.duration) ? audio.duration : durationRef.current;
  }

  function requestEndedIfAudioIsComplete(audio: HTMLAudioElement) {
    if (audio.ended || (Number.isFinite(audio.duration) && audio.currentTime > audio.duration)) {
      requestEnded();
      return true;
    }

    return false;
  }

  function startMobileOptionsDrag(pointerY: number) {
    mobileOptionsDragStartRef.current = pointerY;
  }

  function finishMobileOptionsDrag(pointerY: number) {
    const dragStart = mobileOptionsDragStartRef.current;
    mobileOptionsDragStartRef.current = null;
    if (dragStart === null) return;

    const dragDistance = pointerY - dragStart;
    if (dragDistance < -24) {
      setIsMobileOptionsOpen(true);
    } else if (dragDistance > 24) {
      setIsMobileOptionsOpen(false);
    }
  }

  function handleSeekSliderChange(value: number[]) {
    const nextTime = value[0] ?? 0;
    if (isRemoteSynced) seekTo(nextTime, "seek-slider");
    onSeek(nextTime);
  }

  function handleSeekSliderKeyDownCapture(event: KeyboardEvent) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      onPreviousTrack();
      return;
    }

    if (event.key === "ArrowRight") {
      event.preventDefault();
      event.stopPropagation();
      onNextTrack();
    }
  }

  function handleVolumeSliderChange(value: number[]) {
    const nextVolume = value[0] ?? 0;
    changeVolume(nextVolume);
    onVolumeChange(nextVolume);
  }

  useImperativeHandle(
    ref,
    () => ({
      getCurrentTime: () => {
        const scheduledTime = getScheduledPosition();
        if (scheduledTime !== null) return scheduledTime;
        const audio = audioRef.current;
        return isTauriRuntime && audio && audio.readyState >= 1 && pendingAudioSeek.current === null
          ? audio.currentTime
          : currentTimeRef.current;
      },
      getVolume: () => volume,
      resetPosition,
      seekTo,
      setVolume: changeVolume,
      stepVolume: (delta: number) => changeVolume(volume + delta),
      toggleMute: () => changeVolume(volume > 0 ? 0 : 0.85),
    }),
    [currentTrack, effectiveDuration, getScheduledPosition, isTauriRuntime, onScheduledSeek, onScheduledVolumeChange, playbackGain, volume],
  );

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.volume = volume * playbackGain;
    }
  }, [audioRef, currentTrack?.id, playbackGain, volume]);

  useEffect(() => {
    resetPosition();
    if (
      import.meta.env.DEV
      && performance.getEntriesByType("measure").length >= developmentPerformanceMeasureLimit
    ) {
      performance.clearMeasures();
    }
  }, [currentTrack?.id, currentTrack?.filePath]);

  const handleAudioLoadedMetadata = useEffectEvent(() => {
    const audio = audioRef.current;
    if (!audio || isScheduledPlayback()) return;
    const nextDuration = Number.isFinite(audio.duration) ? audio.duration : getTrackDurationSeconds(currentTrack);
    if (pendingAudioSeek.current !== null) {
      audio.currentTime = Math.min(pendingAudioSeek.current, nextDuration || pendingAudioSeek.current);
      pendingAudioSeek.current = null;
      currentTimeRef.current = audio.currentTime;
    }
    publishPosition(currentTimeRef.current, nextDuration);
  });

  const handleAudioTimeUpdate = useEffectEvent(() => {
    const audio = audioRef.current;
    if (!audio || isScheduledPlayback()) return;

    const now = performance.now();
    currentTimeRef.current = audio.currentTime;
    if (requestEndedIfAudioIsComplete(audio)) {
      return;
    }

    if (now - lastTimeUpdateRef.current < 500) return;

    lastTimeUpdateRef.current = now;
    publishPosition(audio.currentTime);
  });

  const handleAudioEnded = useEffectEvent(() => {
    if (!isScheduledPlayback()) requestEnded();
  });

  const handleAudioError = useEffectEvent(() => {
    const audio = audioRef.current;
    if (!audio?.getAttribute("src") || isScheduledPlayback()) return;
    onPlaybackError(getAudioErrorMessage(audio, currentTrack));
  });

  useEffect(() => {
    const elements = [primaryAudioRef.current, secondaryAudioRef.current].filter((audio) => audio !== null);
    const forActiveAudio = (handle: () => void) => (event: Event) => {
      if (event.currentTarget === audioRef.current) handle();
    };
    const listeners = [
      ["loadedmetadata", forActiveAudio(handleAudioLoadedMetadata)],
      ["timeupdate", forActiveAudio(handleAudioTimeUpdate)],
      ["ended", forActiveAudio(handleAudioEnded)],
      ["error", forActiveAudio(handleAudioError)],
    ] as const;
    for (const audio of elements) {
      for (const [name, handler] of listeners) audio.addEventListener(name, handler);
    }

    return () => {
      for (const audio of elements) {
        for (const [name, handler] of listeners) audio.removeEventListener(name, handler);
      }
    };
  }, [audioRef, primaryAudioRef, secondaryAudioRef]);

  useEffect(() => {
    if (!isPlaying || !isTauriRuntime || !currentTrack?.filePath) return;

    const timer = window.setInterval(() => {
      const audio = audioRef.current;
      if (!audio) return;
      const scheduledTime = getScheduledPosition();
      if (scheduledTime !== null) {
        publishPosition(scheduledTime, getScheduledDuration() ?? getAudioDuration(audio));
        return;
      }
      if (isScheduledPlayback()) return;
      const nextDuration = getAudioDuration(audio);
      publishPosition(audio.currentTime, nextDuration);
      requestEndedIfAudioIsComplete(audio);
    }, 250);

    return () => window.clearInterval(timer);
  }, [audioRef, currentTrack, getScheduledDuration, getScheduledPosition, isPlaying, isScheduledPlayback, isTauriRuntime, onEnded]);

  useEffect(() => {
    if (!isPlaying || isRemoteSynced || (isTauriRuntime && currentTrack?.filePath)) return;
    const mockDuration = effectiveDuration || getTrackDurationSeconds(currentTrack);
    const timer = window.setInterval(() => {
      const nextValue = currentTimeRef.current + 1;
      publishPosition(nextValue, mockDuration);

      if (mockDuration > 0 && nextValue >= mockDuration) {
        publishPosition(mockDuration, mockDuration);
        window.clearInterval(timer);
        window.setTimeout(() => requestEnded(), 0);
      }
    }, 1000);

    return () => window.clearInterval(timer);
  }, [currentTrack, effectiveDuration, isPlaying, isRemoteSynced, isTauriRuntime, onEnded]);

  return (
    <section
      className={[
        isMobileOptionsOpen ? "player-bar mobile-options-open" : "player-bar",
        currentArtworkSrc ? "has-artwork-bg" : "",
        isPlaying ? "is-playing" : "",
        isQueueOpen ? "queue-popover-open" : "",
        isMiniPlayer ? "is-mini-player" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      aria-label={t("player.label")}
      data-playback-source={playbackSource?.type ?? "none"}
      style={playerStyle}
    >
      <button
        aria-expanded={isMobileOptionsOpen}
        aria-label={t("player.options")}
        className="player-mobile-options-handle"
        onClick={() => setIsMobileOptionsOpen((value) => !value)}
        onPointerCancel={() => {
          mobileOptionsDragStartRef.current = null;
        }}
        onPointerDown={(event) => startMobileOptionsDrag(event.clientY)}
        onPointerUp={(event) => finishMobileOptionsDrag(event.clientY)}
        title={t("player.options")}
        type="button"
      >
        <span aria-hidden="true" />
      </button>
      <div className="player-track">
        <button
          aria-label={currentSourceButtonLabel}
          className="player-artwork-button"
          disabled={!playbackSource}
          onClick={onSelectCurrentSource}
          title={playbackSource ? currentSourceButtonLabel : undefined}
          type="button"
        >
          {currentArtworkSrc ? (
            <img
              alt={playbackSource?.type === "playlist"
                ? t("playlists.artworkAlt", { playlist: playbackSource.playlist.name })
                : t("album.artworkAlt", { album: currentSourceTitle })}
              src={currentArtworkSrc}
            />
          ) : playbackSource?.type === "playlist" ? (
            <ListMusic aria-hidden="true" />
          ) : (
            <span aria-hidden="true">{currentSourceTitle.charAt(0).toUpperCase()}</span>
          )}
        </button>
        <div className="player-track-copy" key={currentTrack?.id ?? "empty"}>
          <p className="eyebrow">{t("player.nowPlaying")}</p>
          <strong>{currentTrack ? localizeLibraryText(currentTrack.title, t) : t("player.nothingSelected")}</strong>
          <span>
            {currentTrack
              ? playbackSource?.type === "playlist"
                ? t("player.playlistSource", { playlist: playbackSource.playlist.name })
                : localizeLibraryText(currentTrack.artist, t)
              : t("player.pickPrompt")}
          </span>
          {playbackError ? (
            <small role="alert">{t("player.playbackError", { message: playbackError })}</small>
          ) : null}
        </div>
      </div>
      <div className="player-main">
        <div className="transport-controls">
          <Button
            aria-label={t("player.previous")}
            className="control-button icon-button musical-ripple-button"
            disabled={!currentTrack}
            onClick={onPreviousTrack}
            title={t("player.previous")}
            type="button"
            variant="outline"
          >
            <ChevronLeft />
          </Button>
          <Button
            aria-label={currentTrack ? (isPlaying ? t("player.pause") : t("player.play")) : t("player.idle")}
            className="play-button icon-button musical-ripple-button"
            disabled={!currentTrack}
            onClick={onTogglePlayback}
            title={currentTrack ? (isPlaying ? t("player.pause") : t("player.play")) : t("player.idle")}
            type="button"
          >
            {isPlaying ? <Pause /> : <Play />}
          </Button>
          <Button
            aria-label={t("player.next")}
            className="control-button icon-button musical-ripple-button"
            disabled={!currentTrack}
            onClick={onNextTrack}
            title={t("player.next")}
            type="button"
            variant="outline"
          >
            <ChevronRight />
          </Button>
        </div>
        <label className="progress-control">
          <span>{formatSeconds(Math.floor(currentTime))}</span>
          <Slider
            aria-label={t("player.seek")}
            className="seek-slider"
            disabled={!currentTrack}
            max={Math.max(1, Math.floor(effectiveDuration))}
            min={0}
            onKeyDownCapture={handleSeekSliderKeyDownCapture}
            onValueChange={handleSeekSliderChange}
            step={1}
            style={{ "--seek-progress": `${seekProgress}%` } as CSSProperties}
            value={[Math.floor(currentTime)]}
          />
          <span>{formatSeconds(Math.floor(effectiveDuration))}</span>
        </label>
      </div>
      <div className="player-options">
        <Toggle
          className={isShuffle ? "option-button active" : "option-button"}
          disabled={queueLength < 2}
          pressed={isShuffle}
          onPressedChange={onShuffleChange}
        >
          <Shuffle />
          {t("player.shuffle")}
        </Toggle>
        <Button className={repeatMode !== "off" ? "option-button active" : "option-button"} onClick={onCycleRepeat} type="button" variant="outline">
          {repeatMode === "one" ? <Repeat1 /> : <Repeat />}
          {repeatMode === "off" ? t("player.repeatOff") : repeatMode === "all" ? t("player.repeatAll") : t("player.repeatOne")}
        </Button>
        <label className="volume-control">
          {volume > 0 ? <Volume2 aria-hidden="true" /> : <VolumeX aria-hidden="true" />}
          <span>{t("player.volume")}</span>
          <Slider
            aria-label={t("player.volume")}
            className="volume-slider"
            max={1}
            min={0}
            onValueChange={handleVolumeSliderChange}
            step={0.01}
            value={[volume]}
          />
        </label>
      </div>
      <div
        className={isQueueOpen ? "queue-popover-wrap open" : "queue-popover-wrap"}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !isQueueOpen) return;
          event.stopPropagation();
          setIsQueueHovered(false);
          setIsQueuePinnedOpen(false);
          queueToggleRef.current?.focus();
        }}
        onMouseEnter={() => setIsQueueHovered(true)}
        onMouseLeave={() => setIsQueueHovered(false)}
      >
        <button
          aria-controls={queuePopoverId}
          aria-expanded={isQueueOpen}
          aria-label={t("player.queueToggle")}
          className="queue-count"
          onClick={() => {
            setIsQueueHovered(false);
            setIsQueuePinnedOpen((value) => !value);
          }}
          ref={queueToggleRef}
          type="button"
        >
          {t("player.queue")} / {t("player.queueCount", { count: queueLength })}
        </button>
        <div className="queue-popover" id={queuePopoverId} role="region" aria-label={t("player.queue")}>
          {!isRemoteSynced && queueTracks.length > 0 ? (
            <form className="queue-save-form" onSubmit={(event) => {
              event.preventDefault();
              if (isSavingQueue) return;
              setIsSavingQueue(true);
              setQueueSaveStatus(null);
              void onSaveQueue(queueTracks.map((track) => track.id), queueSaveName || t("playlists.savedQueueName"))
                .then((saved) => setQueueSaveStatus(saved ? "saved" : "failed"))
                .catch(() => setQueueSaveStatus("failed"))
                .finally(() => setIsSavingQueue(false));
            }}>
              <input aria-label={t("playlists.queueNamePrompt")} data-keyboard-scope="text"
                onChange={(event) => setQueueSaveName(event.currentTarget.value)}
                placeholder={t("playlists.savedQueueName")} value={queueSaveName} />
              <button disabled={isSavingQueue} type="submit">{t("playlists.saveQueue")}</button>
              {queueSaveStatus ? <span role="status">{t(queueSaveStatus === "saved" ? "playlists.saveSuccess" : "playlists.saveFailed")}</span> : null}
            </form>
          ) : null}
          <div className="queue-popover-list">
            {queueTracks.map((track, index) => {
              const isCurrentTrack = currentTrackIndex === index;
              const trackTitle = localizeLibraryText(track.title, t);
              const labelValues = { track: trackTitle };
              return (
                <div
                  className={isCurrentTrack ? "queue-popover-row current" : "queue-popover-row"}
                  draggable={!isRemoteSynced}
                  key={`${track.id}:${index}`}
                  onDragEnd={() => { draggedQueueIndex.current = null; }}
                  onDragOver={(event) => {
                    if (draggedQueueIndex.current !== null) event.preventDefault();
                  }}
                  onDragStart={(event) => {
                    draggedQueueIndex.current = index;
                    event.dataTransfer.setData("text/plain", trackTitle);
                    event.dataTransfer.effectAllowed = "move";
                  }}
                  onDrop={(event) => {
                    const from = draggedQueueIndex.current;
                    if (from === null) return;
                    event.preventDefault();
                    onMoveQueueTrack(from, index);
                    draggedQueueIndex.current = null;
                  }}
                >
                  <span className="queue-track-index">{index + 1}</span>
                  <button
                    className="queue-track-copy"
                    aria-current={isCurrentTrack ? "true" : undefined}
                    onClick={() => onPlayQueueTrack(track, index)}
                    type="button"
                  >
                    <strong>{trackTitle}</strong>
                    <span>{localizeLibraryText(track.artist, t)}</span>
                  </button>
                  <span className="queue-track-duration">{formatTrackDuration(track)}</span>
                  {!isRemoteSynced ? (
                    <div className="queue-track-actions">
                      <button aria-label={t("playlists.moveTrackUp", labelValues)} disabled={index === 0}
                        onClick={() => onMoveQueueTrack(index, index - 1)} title={t("playlists.moveUp")} type="button">
                        <ArrowUp aria-hidden="true" />
                      </button>
                      <button aria-label={t("playlists.moveTrackDown", labelValues)} disabled={index === queueLength - 1}
                        onClick={() => onMoveQueueTrack(index, index + 1)} title={t("playlists.moveDown")} type="button">
                        <ArrowDown aria-hidden="true" />
                      </button>
                      <button aria-label={t("playbackExtra.removeTrack", labelValues)}
                        onClick={() => onRemoveQueueTrack(index)} title={t("playlists.remove")} type="button">
                        <Trash2 aria-hidden="true" />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
          {!isRemoteSynced ? (
            <details className="queue-playback-settings">
              <summary>{t("playbackExtra.settings")}</summary>
              {isTauriRuntime ? (
                <>
                  <label>
                    <input checked={playbackOptions.preloadNext} onChange={(event) => onPlaybackOptionsChange({ ...playbackOptions, preloadNext: event.target.checked })} type="checkbox" />
                    {t("playbackExtra.gapless")}
                  </label>
                  <label>
                    <input checked={playbackOptions.normalizeVolume} onChange={(event) => onPlaybackOptionsChange({ ...playbackOptions, normalizeVolume: event.target.checked })} type="checkbox" />
                    {t("playbackExtra.normalize")}
                  </label>
                  <label>
                    <input checked={playbackOptions.skipPlaybackErrors} onChange={(event) => onPlaybackOptionsChange({ ...playbackOptions, skipPlaybackErrors: event.target.checked })} type="checkbox" />
                    {t("playbackExtra.skipErrors")}
                  </label>
                </>
              ) : null}
              <label>
                {t("playbackExtra.sleepTimer")}
                <select
                  onChange={(event) => {
                    const value = event.target.value;
                    onSleepTimerChange(value === "album" ? value : Number(value) || null);
                  }}
                  value={sleepTimer?.type === "album" ? "album" : sleepTimer?.minutes ?? ""}
                >
                  <option value="">{t("playbackExtra.timerOff")}</option>
                  {[15, 30, 60, 90].map((minutes) => (
                    <option key={minutes} value={minutes}>{t("playbackExtra.minutes", { count: minutes })}</option>
                  ))}
                  <option disabled={!currentTrack} value="album">{t("playbackExtra.albumsEnd")}</option>
                </select>
              </label>
            </details>
          ) : null}
        </div>
      </div>
      {isTauriRuntime ? (
        <button
          aria-label={t(isMiniPlayer ? "playbackExtra.restorePlayer" : "playbackExtra.miniPlayer")}
          className="mini-player-toggle"
          onClick={onToggleMiniPlayer}
          title={t(isMiniPlayer ? "playbackExtra.restorePlayer" : "playbackExtra.miniPlayer")}
          type="button"
        >
          {isMiniPlayer ? <Maximize2 aria-hidden="true" /> : <Minimize2 aria-hidden="true" />}
        </button>
      ) : null}
      <Button
        aria-label={t("player.openVisualizerAccessible")}
        className="visualizer-open-icon-button icon-button"
        disabled={!currentTrack}
        onClick={onOpenVisualizer}
        title={t("player.openVisualizer")}
        type="button"
        variant="outline"
      >
        <Maximize2 />
        <span className="sr-only">{t("player.openVisualizer")}</span>
      </Button>
    </section>
  );
}
