import { confirm as confirmDialog, open as openDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  type PointerEvent,
  type TouchEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { getInitialLocale, translate, type Locale, type TranslationKey } from "../../i18n";
import type { Album, EntityId, Track, LibrarySnapshot, PlaybackSource, Playlist } from "../../types/audio";
import {
  type AlbumListMode,
  type AlbumSortDirection,
  type AlbumSortMode,
  type AlbumViewMode,
  type I18nMessage,
  type PlaylistSortMode,
  type RepeatMode,
  type ThemeName,
  isThemeName,
} from "../../types/app";
import {
  type AlbumTagDraft,
  type TrackTagDraft,
} from "../../lib/tagEditing";
import { checkAppUpdate, installAppUpdate, type AvailableAppUpdate } from "../../lib/appUpdates";
import {
  getBackendMediaSrc,
  hasRealBackend,
  isBrowserBackendRuntime,
  isMockDataRuntime,
  isTauriRuntime,
  type QueuedRemotePlayerCommand,
  type RemotePlayerState,
} from "../../lib/backend";
import { useGlobalMediaKeys } from "../../lib/useGlobalMediaKeys";
import { getMockAudioAnalysisSegment, mockAlbums } from "../../lib/mockData";
import { filterAndSortAlbums } from "../../lib/albumFilters";
import { getArtworkSrc, getAlbumJumpTarget, toI18nError } from "../../lib/libraryUtils";
import {
  buildArtworkSearchQuery,
  buildGoogleImagesUrl,
  computeArtworkReleaseMatchScore,
  readCachedArtworkRelease,
  readCachedArtworkPreviewPath,
  type ArtworkCandidate,
  type ArtworkSearchProgress,
  type ArtworkSearchProgressView,
  type ArtworkReleaseInspectResult,
  writeCachedArtworkRelease,
  writeCachedArtworkPreviewPath,
} from "../../lib/artworkSearch";
import {
  getArtworkCandidateSelectionPreview,
  hydrateArtworkCandidatePreview as hydrateArtworkCandidatePreviewState,
} from "../../lib/artworkCandidatePreviewState";
import { makeAlbumTagDraft } from "../../lib/tagDraftUtils";
import {
  getAlbumQueueTracks,
  getInitialAlbumId,
  getInitialTrack,
  getNextRepeatMode,
  getStoredPlaybackPreferences,
  getToggledQueueTracks,
  isRepeatMode,
  resolveEndedTrack,
  shuffleTracks,
  storePlaybackPreferences,
  type PlaybackPreferences,
  type PlaybackResolutionState,
} from "../../lib/playback";
import { getActiveQueueIndex, insertQueueTracks, moveQueueTrack, type QueuePlacement } from "../../features/playback/domain/playbackQueue";
import { getNextTrackIndex } from "../../features/playback/domain/playbackResolution";
import {
  getPlaybackOptions,
  getPlaybackSession,
  restorePlaybackSession,
  storePlaybackOptions,
  storePlaybackSession,
} from "../../features/playback/infrastructure/playbackStorage";
import { getHeapUsageMb, logRenderDiagnostic } from "../../lib/renderDiagnostics";
import { makeTrackTagDraft } from "../../lib/trackTagDraftUtils";
import { useRemoteAccess } from "../../lib/useRemoteAccess";
import { getMcpSettings, setMcpEnabled } from "../../lib/mcpSettings";
import { getAppPreferences, updateAppPreferences } from "../../lib/appPreferences";
import { type LibrarySidebarSection, type LibrarySidebarSectionState } from "../../components/LibrarySidebar";
import { type PlayerBarHandle } from "../../components/PlayerBar";
import {
  makeAudioAnalysisPacketFromSegment,
} from "../../features/remote-player/domain/audioAnalysisPacket";
import {
  estimateRemotePlaybackTime,
  getRemotePlayerStateAgeSeconds,
  type RemotePlaybackClock,
  type RemotePlayerTiming,
} from "../../features/remote-player/domain/remotePlaybackClock";
import {
  getStoredLibraryMenuOpen,
  getStoredLibrarySidebarSectionState,
  getStoredSidebarCollapsed,
  getStoredThemeName,
  storeLibraryMenuOpen,
  storeLibrarySidebarSectionState,
  storeLocale,
  storeSidebarCollapsed,
  storeThemeName,
} from "../../features/preferences/infrastructure/localStoragePreferencesRepository";
import {
  findAlbumByTrackId as findAlbumByTrackIdInLibrary,
  findTrackById as findTrackByIdInLibrary,
  findTracksByIds as findTracksByIdsInLibrary,
} from "../../features/library/domain/librarySelection";
import {
  addTracksToPlaylist,
  addTrackToPlaylist,
  createPlaylist,
  createPlaylistWithTracks,
  deletePlaylist,
  loadLibrarySnapshot,
  loadPlaylist,
  loadTrackLyrics as loadTrackLyricsFromRepository,
  removePlaylistTrack,
  renamePlaylist,
  reorderPlaylistTrack,
  scanMusicFolder,
  updatePlaylistArtwork,
} from "../../features/library/infrastructure/tauriLibraryRepository";
import {
  loadTrackAudioSource,
  loadPlaybackGain,
  readGaplessTrackAudio,
  pauseHtmlAudio,
  playHtmlAudio,
  releaseTrackAudioSource,
} from "../../features/playback/infrastructure/htmlAudioPlayer";
import { updateMediaSessionMetadata } from "../../features/playback/infrastructure/mediaSessionAdapter";
import { GaplessAudioPlayer, type DecodedTrack } from "../../features/playback/infrastructure/gaplessAudioPlayer";
import { useListeningHistoryRecorder } from "../../features/playback/presentation/useListeningHistoryRecorder";
import {
  getRemotePlayerCommands,
  getRemotePlayerState,
  publishRemotePlayerState,
  sendRemotePlayerCommand,
} from "../../features/remote-player/infrastructure/remotePlayerRepository";
import { updateAlbumTags } from "../../features/tag-editing/application/updateAlbumTags";
import { inspectArtworkRelease } from "../../features/tag-editing/application/inspectArtworkRelease";
import { previewArtworkCandidate } from "../../features/tag-editing/application/previewArtworkCandidate";
import { searchArtworkCandidates } from "../../features/tag-editing/application/searchArtworkCandidates";
import { updateAlbumArtwork } from "../../features/tag-editing/application/updateAlbumArtwork";
import { updateTrackTags } from "../../features/tag-editing/application/updateTrackTags";
import { updateTrackUserState } from "../../features/tag-editing/application/updateTrackUserState";
import {
  albumPanelDragTolerance,
  albumPanelSwipeThreshold,
  audioAnalysisSampleIntervalMs,
  libraryCommandPollIntervalMs,
  playerCommandPollIntervalMs,
  remotePlaybackClockSnapThresholdSeconds,
  remotePlayerStateSyncIntervalMs,
  remotePlayerStateTransitDelayMaxSeconds,
  staleRemotePlayerStateToleranceSeconds,
  trackLongPressDelayMs,
  trackLongPressMoveTolerance,
} from "./useAppControllerConfig";
import type {
  AlbumPanelDragStart,
  BackgroundAnalysisStatusPayload,
  LibraryLoadProgressPayload,
  LibraryScanProgressPayload,
  RemotePlayerStateSnapshot,
  SuppressedTrackClick,
  TrackLongPressState,
} from "./useAppControllerTypes";
import { areEntityIdArraysEqual, waitForNextPaint } from "./useAppControllerUtils";
import { dispatchRemotePlayerCommand } from "./remotePlayerCommandDispatcher";
import { getCommandEntityId } from "../../features/remote-player/domain/remoteCommand";
import { useRemoteAudioAnalysisCache } from "./useRemoteAudioAnalysisCache";
import {
  hasAlbumTagChanges as getHasAlbumTagChanges,
  hasTrackTagChanges as getHasTrackTagChanges,
  parseOptionalYear,
} from "../../features/tag-editing/domain/tagValidation";

type SleepTimer = { type: "time"; deadline: number; minutes: number } | { type: "album"; albumId: EntityId };

export function useAppController() {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const primaryAudioRef = useRef<HTMLAudioElement | null>(null);
  const secondaryAudioRef = useRef<HTMLAudioElement | null>(null);
  const preparedAudioRef = useRef<{ audio: HTMLAudioElement; sourceKey: string } | null>(null);
  const promotedAudioRef = useRef<{ audio: HTMLAudioElement; sourceKey: string } | null>(null);
  const playbackGainsRef = useRef(new Map<string, number>());
  const [, updatePlaybackGains] = useState(0);
  const gaplessPlayerRef = useRef<GaplessAudioPlayer | null>(null);
  const scheduledPathRef = useRef<string | null>(null);
  const decodedTracksRef = useRef(new Map<string, DecodedTrack | null>());
  const [gaplessRevision, updateGaplessRevision] = useState(0);
  const playbackSourceGenerationRef = useRef(0);
  const playbackRequestGenerationRef = useRef(0);
  const playerBarRef = useRef<PlayerBarHandle | null>(null);
  const albumsPanelRef = useRef<HTMLElement | null>(null);
  const albumPanelRef = useRef<HTMLElement | null>(null);
  const albumPanelDragStartRef = useRef<AlbumPanelDragStart | null>(null);
  const trackLongPressRef = useRef<TrackLongPressState | null>(null);
  const suppressedTrackClickRef = useRef<SuppressedTrackClick | null>(null);
  const lastLibraryCommandIdRef = useRef(0);
  const lastRemoteCommandIdRef = useRef(0);
  const lastRemotePlayerStateRef = useRef<RemotePlayerStateSnapshot | null>(null);
  const remoteSyncRequestIdRef = useRef(0);
  const artworkSearchRequestIdRef = useRef(0);
  const remotePlaybackClockRef = useRef<RemotePlaybackClock | null>(null);
  const playbackResolutionRef = useRef<PlaybackResolutionState | null>(null);
  const renderCountRef = useRef(0);
  const sidebarPreferencesHydratedRef = useRef(!isTauriRuntime);
  const [locale, setLocale] = useState<Locale>(() => getInitialLocale());
  const [themeName, setThemeName] = useState<ThemeName>(() => getStoredThemeName(isThemeName));
  const t = useMemo(() => {
    return (key: TranslationKey, values?: Record<string, string | number>) => translate(locale, key, values);
  }, [locale]);
  const [query, setQuery] = useState("");
  const storedPlaybackPreferences = useMemo(() => getStoredPlaybackPreferences(), []);
  const savedPlaybackSession = useMemo(() => isBrowserBackendRuntime ? null : getPlaybackSession(), []);
  const mockPlaybackSession = useMemo(() => hasRealBackend ? null : restorePlaybackSession(savedPlaybackSession, mockAlbums, []), [savedPlaybackSession]);
  const playbackSessionReadyRef = useRef(!hasRealBackend);
  const didRequestStartupLibraryRef = useRef(false);
  const pendingPlaybackPositionRef = useRef<{ trackId: EntityId; seconds: number } | null>(
    mockPlaybackSession?.track ? { trackId: mockPlaybackSession.track.id, seconds: mockPlaybackSession.position } : null,
  );
  const failedPlaybackIndicesRef = useRef(new Set<number>());
  const [playbackOptions, setPlaybackOptions] = useState(getPlaybackOptions);
  const [sleepTimer, storeSleepTimer] = useState<SleepTimer | null>(null);
  const sleepTimerRef = useRef<SleepTimer | null>(null);
  const [libraryPath, setLibraryPath] = useState("");
  const [analysisLibraryPath, setAnalysisLibraryPath] = useState("");
  const [libraryRevision, setLibraryRevision] = useState(0);
  const [libraryInfo, setLibraryInfo] = useState<I18nMessage | null>(
    hasRealBackend ? { key: "status.noLibraryScanned" } : { key: "status.webMockMode" },
  );
  const [updateInfo, setUpdateInfo] = useState<I18nMessage | null>(null);
  const [isCheckingForUpdate, setIsCheckingForUpdate] = useState(false);
  const [hasCheckedForUpdate, setHasCheckedForUpdate] = useState(false);
  const [availableAppUpdate, setAvailableAppUpdate] = useState<AvailableAppUpdate | null>(null);
  const [isMcpEnabled, setIsMcpEnabled] = useState(false);
  const [mcpUrl, setMcpUrl] = useState<string | null>(null);
  const [mcpError, setMcpError] = useState<string | null>(null);
  const [albums, setAlbums] = useState<Album[]>(hasRealBackend ? [] : mockAlbums);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [selectedAlbumId, setSelectedAlbumId] = useState<EntityId | null>(() =>
    hasRealBackend ? null : getInitialAlbumId(mockAlbums, storedPlaybackPreferences.selectedAlbumId),
  );
  const [selectedPlaylistId, setSelectedPlaylistId] = useState<EntityId | null>(null);
  const [selectedTrackId, setSelectedTrackId] = useState<EntityId | null>(null);
  const [playbackAlbumId, setPlaybackAlbumId] = useState<EntityId | null>(() =>
    hasRealBackend ? null : mockPlaybackSession
      ? mockPlaybackSession.albumId
      : getInitialAlbumId(mockAlbums, storedPlaybackPreferences.playbackAlbumId),
  );
  const [playbackPlaylistId, setPlaybackPlaylistId] = useState<EntityId | null>(null);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(() =>
    hasRealBackend ? null : mockPlaybackSession
      ? mockPlaybackSession.track
      : getInitialTrack(mockAlbums, getInitialAlbumId(mockAlbums, storedPlaybackPreferences.playbackAlbumId)),
  );
  const [playbackQueueTrackIds, storeQueueTrackIds] = useState<EntityId[]>(() => {
    if (hasRealBackend) return [];
    if (mockPlaybackSession) return mockPlaybackSession.queueTrackIds;
    const initialAlbumId = getInitialAlbumId(mockAlbums, storedPlaybackPreferences.playbackAlbumId);
    const initialAlbum = mockAlbums.find((album) => album.id === initialAlbumId);
    const initialTrack = getInitialTrack(mockAlbums, initialAlbumId);
    return initialAlbum
      ? getAlbumQueueTracks(initialAlbum, storedPlaybackPreferences.isShuffle, initialTrack).map((track) => track.id)
      : [];
  });
  const playbackQueueTrackIdsRef = useRef(playbackQueueTrackIds);
  const customQueueOrderRef = useRef<EntityId[] | null>(mockPlaybackSession?.queueTrackIds ?? null);
  const [queueIndexHint, setQueueIndexHint] = useState<number | null>(mockPlaybackSession?.currentIndex ?? null);
  const queueIndexHintRef = useRef(queueIndexHint);
  const explicitlyEmptyQueueRef = useRef(mockPlaybackSession?.queueTrackIds.length === 0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [listeningEpisodeVersion, setListeningEpisodeVersion] = useState(0);
  const [audioSourceKey, setAudioSourceKey] = useState<string | null>(null);
  const [audioReloadRequest, reloadAudioSource] = useState(0);
  const [isScanning, setIsScanning] = useState(false);
  const [isShuffle, setIsShuffle] = useState(storedPlaybackPreferences.isShuffle);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>(storedPlaybackPreferences.repeatMode);
  const [albumViewMode, setAlbumViewMode] = useState<AlbumViewMode>("large");
  const [albumListMode, setAlbumListMode] = useState<AlbumListMode>("album");
  const [albumSortMode, setAlbumSortMode] = useState<AlbumSortMode>("title");
  const [albumSortDirection, setAlbumSortDirection] = useState<AlbumSortDirection>("asc");
  const [playlistSortMode, setPlaylistSortMode] = useState<PlaylistSortMode>("name");
  const [playlistSortDirection, setPlaylistSortDirection] = useState<AlbumSortDirection>("asc");
  const [lyricsOnly, setLyricsOnly] = useState(false);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() =>
    isTauriRuntime ? false : getStoredSidebarCollapsed(),
  );
  const [isAlbumPanelCollapsed, setIsAlbumPanelCollapsed] = useState(false);
  const [isLibraryMenuOpen, setIsLibraryMenuOpen] = useState(() => getStoredLibraryMenuOpen());
  const [librarySidebarSectionState, setLibrarySidebarSectionState] = useState<LibrarySidebarSectionState>(() =>
    getStoredLibrarySidebarSectionState(),
  );
  const [isLibrarySettingsOpen, setIsLibrarySettingsOpen] = useState(false);
  const [playbackError, setPlaybackError] = useState<string | null>(null);
  const [isAlbumTagEditing, setIsAlbumTagEditing] = useState(false);
  const [albumTagDraft, setAlbumTagDraft] = useState<AlbumTagDraft>(() => makeAlbumTagDraft(mockAlbums[0] ?? null));
  const [isSavingAlbumTags, setIsSavingAlbumTags] = useState(false);
  const [albumTagMessage, setAlbumTagMessage] = useState<I18nMessage | null>(null);
  const [detailTrackId, setDetailTrackId] = useState<EntityId | null>(null);
  const [trackDetailTab, setTrackDetailTab] = useState<"info" | "lyrics" | "artwork">("info");
  const [trackLyricsById, setTrackLyricsById] = useState<Record<string, string | null>>({});
  const lyricsGeneration = useRef(0);
  const [trackTagDraft, setTrackTagDraft] = useState<TrackTagDraft>(() => makeTrackTagDraft(null, mockAlbums[0] ?? null));
  const [editingTrackTag, setEditingTrackTag] = useState<keyof TrackTagDraft | null>(null);
  const [isSavingTrackTags, setIsSavingTrackTags] = useState(false);
  const [isSavingTrackUserState, setIsSavingTrackUserState] = useState(false);
  const [trackTagMessage, setTrackTagMessage] = useState<I18nMessage | null>(null);
  const [artworkDraftPath, setArtworkDraftPath] = useState("");
  const [artworkPreviewSrc, setArtworkPreviewSrc] = useState("");
  const [isSavingArtwork, setIsSavingArtwork] = useState(false);
  const [isArtworkCandidateDialogOpen, setIsArtworkCandidateDialogOpen] = useState(false);
  const [artworkSearchQuery, setArtworkSearchQuery] = useState("");
  const [artworkCandidates, setArtworkCandidates] = useState<ArtworkCandidate[]>([]);
  const [selectedArtworkCandidateId, setSelectedArtworkCandidateId] = useState<string | null>(null);
  const [selectedArtworkRelease, setSelectedArtworkRelease] = useState<ArtworkReleaseInspectResult | null>(null);
  const [artworkCandidatePreviewSrc, setArtworkCandidatePreviewSrc] = useState("");
  const [isInspectingArtworkRelease, setIsInspectingArtworkRelease] = useState(false);
  const [isSearchingArtworkCandidates, setIsSearchingArtworkCandidates] = useState(false);
  const [artworkSearchProgress, setArtworkSearchProgress] = useState<ArtworkSearchProgressView | null>(null);
  const [isPreviewingArtworkCandidate, setIsPreviewingArtworkCandidate] = useState(false);
  const [artworkCandidateMessage, setArtworkCandidateMessage] = useState<I18nMessage | null>(null);
  const [isSavingPlaylistArtwork, setIsSavingPlaylistArtwork] = useState(false);
  const remoteAccess = useRemoteAccess();
  renderCountRef.current += 1;
  useListeningHistoryRecorder(
    currentTrack?.id ?? null,
    libraryPath,
    isPlaying,
    listeningEpisodeVersion,
    () => playerBarRef.current?.getCurrentTime() ?? 0,
  );

  function setPlaybackQueueTrackIds(trackIds: EntityId[], currentIndex: number | null = null, preserveCustomOrder = false) {
    playbackQueueTrackIdsRef.current = trackIds;
    queueIndexHintRef.current = currentIndex;
    explicitlyEmptyQueueRef.current = trackIds.length === 0;
    if (!preserveCustomOrder) customQueueOrderRef.current = null;
    storeQueueTrackIds(trackIds);
    setQueueIndexHint(currentIndex);
  }

  function setEditedQueue(trackIds: EntityId[], currentIndex: number) {
    customQueueOrderRef.current = trackIds;
    setPlaybackQueueTrackIds(trackIds, currentIndex, true);
  }

  function setSleepTimer(timer: SleepTimer | null) {
    sleepTimerRef.current = timer;
    storeSleepTimer(timer);
  }

  useEffect(() => {
    storePlaybackOptions(playbackOptions);
  }, [playbackOptions]);

  useEffect(() => {
    if (!isTauriRuntime || !playbackOptions.preloadNext || typeof AudioContext === "undefined") return;
    const prime = () => {
      try {
        gaplessPlayerRef.current ??= new GaplessAudioPlayer(new AudioContext());
        gaplessPlayerRef.current.prime();
      } catch {
        // The preloaded HTML player can handle the same queue.
      }
    };
    window.addEventListener("pointerdown", prime, { capture: true });
    window.addEventListener("keydown", prime, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", prime, { capture: true });
      window.removeEventListener("keydown", prime, { capture: true });
    };
  }, [playbackOptions.preloadNext]);

  useEffect(() => () => {
    gaplessPlayerRef.current?.dispose();
    gaplessPlayerRef.current = null;
    scheduledPathRef.current = null;
    decodedTracksRef.current.clear();
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
    storeLocale(locale);
  }, [locale]);

  useEffect(() => {
    document.documentElement.dataset.theme = themeName;
    storeThemeName(themeName);
  }, [themeName]);

  useEffect(() => {
    if (!isTauriRuntime) {
      storeSidebarCollapsed(isSidebarCollapsed);
      return;
    }
    if (!sidebarPreferencesHydratedRef.current) return;
    void updateAppPreferences({ sidebarCollapsed: isSidebarCollapsed }).catch(() => {
      // A preference write must not interrupt the player UI.
    });
  }, [isSidebarCollapsed]);

  useEffect(() => {
    if (!isTauriRuntime) return;

    void getAppPreferences()
      .then((preferences) => {
        sidebarPreferencesHydratedRef.current = true;
        setIsSidebarCollapsed(preferences.sidebarCollapsed);
      })
      .catch(() => {
        sidebarPreferencesHydratedRef.current = true;
      });
  }, []);

  useEffect(() => {
    storeLibraryMenuOpen(isLibraryMenuOpen);
  }, [isLibraryMenuOpen]);

  useEffect(() => {
    storeLibrarySidebarSectionState(librarySidebarSectionState);
  }, [librarySidebarSectionState]);

  useEffect(() => {
    const playbackPreferences: PlaybackPreferences = {
      isShuffle,
      playbackAlbumId,
      repeatMode,
      selectedAlbumId,
    };
    storePlaybackPreferences(playbackPreferences);
  }, [isShuffle, playbackAlbumId, repeatMode, selectedAlbumId]);

  useEffect(() => {
    if (!hasRealBackend || didRequestStartupLibraryRef.current) return;
    didRequestStartupLibraryRef.current = true;
    void refreshLibrary({ resetPlayback: true });
  }, []);

  useEffect(() => {
    if (!isTauriRuntime) return;

    const unlistenLoad = listen<LibraryLoadProgressPayload>("musical-library-load-progress", (event) => {
      const payload = event.payload;
      if (payload.status === "completed") return;

      if (payload.status === "opening") {
        setLibraryInfo({ key: "status.libraryLoadOpening" });
        return;
      }

      if (payload.status === "assets") {
        setLibraryInfo({ key: "status.libraryLoadAssets", values: { albums: payload.total, tracks: payload.tracks } });
        return;
      }

      setLibraryInfo({
        key: "status.libraryLoadAlbums",
        values: {
          albums: payload.processed,
          total: payload.total,
          tracks: payload.tracks,
        },
      });
    });

    const unlistenScan = listen<LibraryScanProgressPayload>("musical-library-scan-progress", (event) => {
      const payload = event.payload;
      if (payload.status === "completed") return;

      if (payload.status === "discovering") {
        setLibraryInfo({ key: "status.scanDiscovering", values: { libraryPath: payload.libraryPath } });
        return;
      }

      if (payload.status === "writing") {
        setLibraryInfo({
          key: "status.scanWriting",
          values: { imported: payload.imported, skipped: payload.skipped },
        });
        return;
      }

      setLibraryInfo({
        key: "status.scanReading",
        values: {
          imported: payload.imported,
          processed: payload.processed,
          skipped: payload.skipped,
          total: payload.total,
        },
      });
    });

    const unlisten = listen<BackgroundAnalysisStatusPayload>("musical-analysis-status", (event) => {
      const payload = event.payload;
      if (payload.status === "started") {
        setLibraryInfo({ key: "status.analysisStarted", values: { tracks: payload.total } });
      } else {
        setLibraryInfo({
          key: "status.analysisComplete",
          values: { completed: payload.completed, failed: payload.failed, total: payload.total },
        });
      }
    });

    return () => {
      void unlistenLoad.then((dispose) => dispose());
      void unlistenScan.then((dispose) => dispose());
      void unlisten.then((dispose) => dispose());
    };
  }, []);

  useEffect(() => {
    if (!isTauriRuntime) return;

    const unlisten = listen<ArtworkSearchProgress>("musical-artwork-search-progress", (event) => {
      const payload = event.payload;
      if (payload.requestId !== artworkSearchRequestIdRef.current) return;
      console.info("[artwork-search]", payload);
      setArtworkSearchProgress((progress) => {
        const completed = nextArtworkSearchProgressValue(payload.status, progress?.completed ?? 0);
        return {
          messageKey: payload.messageKey,
          completed,
          total: 100,
        };
      });
    });

    return () => {
      void unlisten.then((dispose) => dispose());
    };
  }, []);

  useEffect(() => {
    if (!isArtworkCandidateDialogOpen || artworkCandidates.length > 0 || !artworkSearchProgress) return;

    const timer = window.setInterval(() => {
      setArtworkSearchProgress((progress) => {
        if (!progress) return progress;
        return {
          ...progress,
          completed: Math.min(progress.completed + 1, 82),
          total: 100,
        };
      });
    }, 850);

    return () => window.clearInterval(timer);
  }, [artworkCandidates.length, artworkSearchProgress !== null, isArtworkCandidateDialogOpen]);

  useEffect(() => {
    void getMcpSettings()
      .then((settings) => {
        setIsMcpEnabled(settings?.enabled ?? false);
        setMcpUrl(settings?.url ?? null);
        setMcpError(null);
      })
      .catch((error: unknown) => {
        setIsMcpEnabled(false);
        setMcpUrl(null);
        setMcpError(String(error));
      });
  }, []);

  useEffect(() => {
    if (!isLibrarySettingsOpen) return;

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") setIsLibrarySettingsOpen(false);
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [isLibrarySettingsOpen]);

  useEffect(() => {
    if (albums.length === 0) {
      setSelectedAlbumId(null);
      setPlaybackAlbumId(null);
      setPlaybackPlaylistId(null);
      setCurrentTrack(null);
      storeQueueTrackIds([]);
      playbackQueueTrackIdsRef.current = [];
      setIsPlaying(false);
      return;
    }

    const selectedAlbum = albums.find((album) => album.id === selectedAlbumId) ?? albums[0];
    if (selectedAlbum.id !== selectedAlbumId) {
      setSelectedAlbumId(selectedAlbum.id);
    }

    if (currentTrack && albums.some((album) => album.tracks.some((track) => track.id === currentTrack.id))) {
      if (!playbackAlbumId || !albums.some((album) => album.id === playbackAlbumId)) {
        const currentAlbum = albums.find((album) => album.tracks.some((track) => track.id === currentTrack.id));
        setPlaybackAlbumId(currentAlbum?.id ?? selectedAlbum.id);
      }
      return;
    }

    if (explicitlyEmptyQueueRef.current) return;

    setPlaybackAlbumId(selectedAlbum.id);
    setPlaybackPlaylistId(null);
    const nextTrack = selectedAlbum.tracks[0] ?? null;
    const nextQueue = getAlbumQueueTracks(selectedAlbum, isShuffle, nextTrack);
    setCurrentTrack(nextTrack);
    setPlaybackQueueTrackIds(nextQueue.map((track) => track.id));
  }, [albums, currentTrack, isShuffle, playbackAlbumId, selectedAlbumId]);

  const reportPlaybackFailure = useEffectEvent((message: string) => handlePlaybackFailure(message));

  useEffect(() => {
    const sourceGeneration = ++playbackSourceGenerationRef.current;
    ++playbackRequestGenerationRef.current;
    setPlaybackError(null);
    playerBarRef.current?.resetPosition();
    setAudioSourceKey(null);

    const prepared = promotedAudioRef.current ?? preparedAudioRef.current;
    const usePrepared = prepared && prepared.sourceKey === currentTrack?.filePath && !prepared.audio.error;
    const audio = usePrepared ? prepared.audio : audioRef.current ?? primaryAudioRef.current;
    if (!audio) return;
    audioRef.current = audio;
    audio.muted = false;
    if (gaplessPlayerRef.current?.position(currentTrack?.filePath) == null) {
      gaplessPlayerRef.current?.stop();
      scheduledPathRef.current = null;
    }
    const sourceGain = playbackOptions.normalizeVolume && currentTrack?.filePath
      ? playbackGainsRef.current.get(currentTrack.filePath) ?? 1
      : 1;
    audio.volume = (playerBarRef.current?.getVolume() ?? 0.85) * sourceGain;
    promotedAudioRef.current = null;
    if (usePrepared) preparedAudioRef.current = null;

    function restorePosition() {
      const pending = pendingPlaybackPositionRef.current;
      if (!pending) return;
      if (pending.trackId !== currentTrack?.id) {
        pendingPlaybackPositionRef.current = null;
        return;
      }
      playerBarRef.current?.seekTo(pending.seconds, "restore");
      pendingPlaybackPositionRef.current = null;
    }
    if (usePrepared) {
      restorePosition();
      setAudioSourceKey(prepared.sourceKey);
      return () => {
        ++playbackRequestGenerationRef.current;
        releaseTrackAudioSource(audio);
      };
    }

    let cancelled = false;
    void loadTrackAudioSource(audio, currentTrack, isTauriRuntime, () => !cancelled && sourceGeneration === playbackSourceGenerationRef.current)
      .then((nextAudioSourceKey) => {
        if (cancelled) return;
        restorePosition();
        if (nextAudioSourceKey) setAudioSourceKey(nextAudioSourceKey);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        reportPlaybackFailure(String(error));
      });
    clearAudioAnalysisPacket();

    return () => {
      cancelled = true;
      ++playbackRequestGenerationRef.current;
      releaseTrackAudioSource(audio);
    };
  }, [currentTrack?.id, currentTrack?.filePath, audioReloadRequest]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isTauriRuntime) return;
    const requestGeneration = ++playbackRequestGenerationRef.current;

    if (!audioSourceKey) {
      pauseHtmlAudio(audio);
      return () => { ++playbackRequestGenerationRef.current; };
    }

    const scheduled = gaplessPlayerRef.current;
    const position = scheduled?.position(audioSourceKey);
    if (position != null) {
      if (isPlaying && playbackOptions.preloadNext) return;
      scheduled?.stop();
      scheduledPathRef.current = null;
      playerBarRef.current?.seekTo(position, "scheduled-pause");
    }
    if (isPlaying) {
      void playHtmlAudio(audio).catch((error: unknown) => {
        if (requestGeneration !== playbackRequestGenerationRef.current
          || gaplessPlayerRef.current?.position(audioSourceKey) != null) return;
        reportPlaybackFailure(`${String(error)} / ${audio.currentSrc || audio.src}`);
      });
    } else {
      pauseHtmlAudio(audio);
    }
    return () => { ++playbackRequestGenerationRef.current; };
  }, [audioSourceKey, isPlaying, playbackOptions.preloadNext]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !isTauriRuntime || !audioSourceKey || !isPlaying) return;
    const requestGeneration = playbackRequestGenerationRef.current;

    const timer = window.setInterval(() => {
      if (!audio.paused || audio.ended || gaplessPlayerRef.current?.position(audioSourceKey) != null) return;
      void playHtmlAudio(audio).catch((error: unknown) => {
        if (requestGeneration !== playbackRequestGenerationRef.current) return;
        reportPlaybackFailure(`${String(error)} / ${audio.currentSrc || audio.src}`);
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [audioSourceKey, isPlaying, isTauriRuntime]);

  const filteredAlbums = useMemo(
    () => filterAndSortAlbums(albums, query, albumSortMode, albumSortDirection, t, lyricsOnly),
    [albumSortDirection, albumSortMode, albums, lyricsOnly, query, t],
  );
  const selectedAlbum =
    albums.find((album) => album.id === selectedAlbumId) ?? filteredAlbums[0] ?? albums[0] ?? null;
  const selectedPlaylist = playlists.find((playlist) => playlist.id === selectedPlaylistId) ?? null;
  const playbackPlaylist = playlists.find((playlist) => playlist.id === playbackPlaylistId) ?? null;
  const selectedAlbumTrackEntries = useMemo(
    () => selectedAlbum?.tracks.map((track, trackIndex) => ({ album: selectedAlbum, track, trackIndex })) ?? [],
    [selectedAlbum],
  );
  const selectedPlaylistTrackEntries = useMemo(
    () =>
      selectedPlaylist?.tracks.map((track, displayIndex) => ({
        album: findAlbumByTrackId(track.id),
        track,
        trackIndex: selectedPlaylist.trackIndexes?.[displayIndex] ?? displayIndex,
      })) ?? [],
    [albums, selectedPlaylist],
  );
  const playbackAlbum =
    albums.find((album) => album.id === playbackAlbumId) ??
    albums.find((album) => album.tracks.some((track) => track.id === currentTrack?.id)) ??
    selectedAlbum;
  const playbackSource: PlaybackSource | null = playbackPlaylist
    ? { type: "playlist", playlist: playbackPlaylist }
    : playbackAlbum
      ? { type: "album", album: playbackAlbum }
      : null;
  const queue = useMemo(() => findTracksByIdsInLibrary(albums, playbackQueueTrackIds), [albums, playbackQueueTrackIds]);
  const queueTrackIds = useMemo(() => queue.map((track) => track.id), [queue]);
  const currentRawIndex = getActiveQueueIndex(playbackQueueTrackIds, currentTrack?.id ?? null, queueIndexHint);
  const currentTrackIndex = currentRawIndex < 0 || queue.length === playbackQueueTrackIds.length
    ? currentRawIndex
    : queueTrackIds.includes(currentTrack?.id ?? "")
      ? findTracksByIdsInLibrary(albums, playbackQueueTrackIds.slice(0, currentRawIndex)).length
      : -1;
  const nextPreloadIndex = getNextTrackIndex({ currentTrackIndex, queue, repeatMode });
  const nextPreloadTrack = queue[nextPreloadIndex];
  const frameAccurateNextTrack = repeatMode === "one"
    || (isShuffle && nextPreloadIndex === 0)
    || (sleepTimer?.type === "album" && (
      nextPreloadIndex <= currentTrackIndex
      || findAlbumByTrackIdInLibrary(albums, nextPreloadTrack?.id ?? null)?.id !== sleepTimer.albumId
    ))
    ? undefined : nextPreloadTrack;
  const playbackGain = playbackOptions.normalizeVolume && currentTrack?.filePath
    ? playbackGainsRef.current.get(currentTrack.filePath) ?? 1
    : 1;
  const nextPlaybackGain = playbackOptions.normalizeVolume && frameAccurateNextTrack?.filePath
    ? playbackGainsRef.current.get(frameAccurateNextTrack.filePath) ?? 1
    : 1;

  const handleScheduledEnded = useEffectEvent((path: string) => {
    if (path === currentTrack?.filePath) handleTrackEnded();
  });
  const currentAudioPath = currentTrack?.filePath;
  const scheduledNextPath = frameAccurateNextTrack?.filePath;
  const scheduledLength = frameAccurateNextTrack?.durationSeconds;

  useEffect(() => {
    if (!isTauriRuntime || !audioSourceKey) return;
    const audio = audioRef.current;
    const onReady = () => updateGaplessRevision((revision) => revision + 1);
    audio?.addEventListener("playing", onReady);
    return () => audio?.removeEventListener("playing", onReady);
  }, [audioSourceKey]);

  function getScheduledPosition() {
    return gaplessPlayerRef.current?.position(currentAudioPath) ?? null;
  }

  function getScheduledDuration() {
    return gaplessPlayerRef.current?.getDuration(currentAudioPath) ?? null;
  }

  function isScheduledPlayback() {
    return scheduledPathRef.current !== null && scheduledPathRef.current === currentAudioPath;
  }

  function seekScheduledPlayback(time: number) {
    gaplessPlayerRef.current?.seek(currentAudioPath, time);
  }

  function changeScheduledVolume(volume: number) {
    gaplessPlayerRef.current?.changeVolume(volume * playbackGain, volume * nextPlaybackGain);
  }

  useEffect(() => {
    const player = gaplessPlayerRef.current;
    if (!player || !isPlaying || !playbackOptions.preloadNext || !currentAudioPath || !scheduledNextPath || scheduledNextPath === currentAudioPath) return;
    const controller = new AbortController();
    const decoded = decodedTracksRef.current;
    for (const path of decoded.keys()) {
      if (path !== currentAudioPath && path !== scheduledNextPath) decoded.delete(path);
    }
    const toDecode = [
      { path: currentAudioPath, track: currentTrack },
      { path: scheduledNextPath, track: frameAccurateNextTrack },
    ];
    for (const { path, track } of toDecode) {
      if (!track || decoded.has(path)) continue;
      void readGaplessTrackAudio(track)
        .then((data) => data ? player.decode(path, data, controller.signal) : null)
        .catch(() => null).then((track) => {
        if (!controller.signal.aborted) {
          decoded.set(path, track);
          updateGaplessRevision((revision) => revision + 1);
        }
      });
    }
    return () => controller.abort();
  }, [isPlaying, playbackOptions.preloadNext, currentAudioPath, currentTrack?.durationSeconds, scheduledNextPath, scheduledLength]);

  useEffect(() => {
    const player = gaplessPlayerRef.current;
    const audio = audioRef.current;
    if (!player || !audio || !isPlaying || !playbackOptions.preloadNext || !currentAudioPath) return;
    const decoded = decodedTracksRef.current;
    const current = decoded.get(currentAudioPath);
    const next = scheduledNextPath && scheduledNextPath !== currentAudioPath ? decoded.get(scheduledNextPath) ?? null : null;
    const volume = playerBarRef.current?.getVolume() ?? 0.85;
    if (player.position(currentAudioPath) != null) {
      scheduledPathRef.current = currentAudioPath;
      player.changeVolume(volume * playbackGain, volume * nextPlaybackGain);
      player.scheduleNext(next, volume * nextPlaybackGain);
      pauseHtmlAudio(audio);
      return;
    }
    player.stop();
    scheduledPathRef.current = null;
    if (current && next && audioSourceKey === currentAudioPath && audio.readyState >= 1
      && player.start(current, audio.currentTime, volume * playbackGain, handleScheduledEnded)) {
      scheduledPathRef.current = currentAudioPath;
      player.scheduleNext(next, volume * nextPlaybackGain);
      pauseHtmlAudio(audio);
    }
  }, [audioSourceKey, currentAudioPath, gaplessRevision, isPlaying, nextPlaybackGain, playbackGain, playbackOptions.preloadNext, scheduledNextPath]);

  useEffect(() => {
    const active = audioRef.current;
    const standby = active === primaryAudioRef.current ? secondaryAudioRef.current : primaryAudioRef.current;
    if (!standby || standby === active) return;
    const path = nextPreloadTrack?.filePath;
    if (!isTauriRuntime || !playbackOptions.preloadNext || !isPlaying || repeatMode === "one" || !path || path === currentTrack?.filePath) {
      if (preparedAudioRef.current?.audio === standby) preparedAudioRef.current = null;
      if (standby.getAttribute("src")) releaseTrackAudioSource(standby);
      return;
    }
    if (preparedAudioRef.current?.sourceKey === path && preparedAudioRef.current.audio === standby) return;

    let cancelled = false;
    preparedAudioRef.current = null;
    standby.preload = "auto";
    void loadTrackAudioSource(standby, nextPreloadTrack, true, () => !cancelled && standby !== audioRef.current)
      .then((sourceKey) => {
        if (!cancelled && sourceKey && standby !== audioRef.current) preparedAudioRef.current = { audio: standby, sourceKey };
      })
      .catch(() => {
        // Load errors are handled if the track is played.
      });
    return () => { cancelled = true; };
  }, [currentTrack?.filePath, nextPreloadTrack?.filePath, isPlaying, repeatMode, playbackOptions.preloadNext]);

  useEffect(() => {
    if (!isTauriRuntime || !playbackOptions.normalizeVolume) return;
    let cancelled = false;
    const tracks = [currentTrack, nextPreloadTrack];
    for (const track of tracks) {
      const path = track?.filePath;
      if (!track || !path || playbackGainsRef.current.has(path)) continue;
      void loadPlaybackGain(track).then((gain) => {
        if (cancelled) return;
        const gains = playbackGainsRef.current;
        if (gains.size >= 100) gains.delete(gains.keys().next().value!);
        gains.set(path, gain);
        updatePlaybackGains((revision) => revision + 1);
      }).catch(() => {});
    }
    return () => { cancelled = true; };
  }, [currentTrack?.filePath, nextPreloadTrack?.filePath, playbackOptions.normalizeVolume]);
  const persistPlaybackSession = useEffectEvent(() => {
    if (!playbackSessionReadyRef.current || isBrowserBackendRuntime) return;
    const pendingPosition = pendingPlaybackPositionRef.current;
    storePlaybackSession({
      albumId: playbackAlbumId,
      playlistId: playbackPlaylistId,
      queueTrackIds,
      currentTrackId: currentTrack?.id ?? null,
      currentIndex: currentTrackIndex,
      position: pendingPosition && pendingPosition.trackId === currentTrack?.id
        ? pendingPosition.seconds
        : playerBarRef.current?.getCurrentTime() ?? 0,
      volume: playerBarRef.current?.getVolume() ?? 0.85,
    });
  });

  useEffect(() => {
    persistPlaybackSession();
  }, [currentTrack?.id, currentTrackIndex, isPlaying, playbackAlbumId, playbackPlaylistId, queueTrackIds]);

  useEffect(() => {
    const save = () => persistPlaybackSession();
    const timer = window.setInterval(save, 1000);
    window.addEventListener("pagehide", save);
    window.addEventListener("beforeunload", save);
    document.addEventListener("visibilitychange", save);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("beforeunload", save);
      document.removeEventListener("visibilitychange", save);
    };
  }, []);
  const {
    audioAnalysisPacketRef,
    clearAudioAnalysisPacket,
    clearRemoteAudioAnalysisPacketCache,
    loadTrackAnalysis,
    resetAudioAnalysisLoad,
  } = useRemoteAudioAnalysisCache({
    currentTrack,
    currentTrackIndex,
    playerBarRef,
    queue,
    remotePlaybackClockRef,
  });
  playbackResolutionRef.current = {
    currentTrackIndex,
    isShuffle,
    playbackAlbumId: playbackAlbum?.id ?? playbackAlbumId,
    queue,
    repeatMode,
    selectedAlbumId,
  };
  const hasAlbumTagChanges = getHasAlbumTagChanges(albumTagDraft, selectedAlbum);
  const displayedLibraryPath = libraryPath.trim() || t("scan.selectLibrary");
  const detailAlbum =
    albums.find((album) => album.tracks.some((track) => track.id === detailTrackId)) ?? selectedAlbum;
  const detailTrack =
    detailAlbum?.tracks.find((track) => track.id === detailTrackId) ?? null;
  const detailArtworkSrc = useMemo(
    () => (detailAlbum ? getArtworkSrc(detailAlbum) : ""),
    [detailAlbum?.artworkPath, detailAlbum?.coverUrl],
  );
  const detailLyrics = detailTrack ? trackLyricsById[String(detailTrack.id)] : null;
  const currentLyrics = currentTrack ? trackLyricsById[String(currentTrack.id)] : null;
  const hasTrackTagChanges = getHasTrackTagChanges(trackTagDraft, detailTrack, detailAlbum);

  useEffect(() => {
    logRenderDiagnostic("App committed", {
      albums: albums.length,
      filteredAlbums: filteredAlbums.length,
      heapMb: getHeapUsageMb(),
      isPlaying,
      render: renderCountRef.current,
      selectedAlbumId: selectedAlbum?.id ?? null,
      trackId: currentTrack?.id ?? null,
    });
  });

  useEffect(() => {
    updateMediaSessionMetadata({ currentTrack, isPlaying, playbackAlbum, t });
  }, [currentTrack, isPlaying, playbackAlbum, t]);

  useEffect(() => {
    if (!selectedAlbum || isAlbumTagEditing) return;
    setAlbumTagDraft(makeAlbumTagDraft(selectedAlbum));
    setAlbumTagMessage(null);
  }, [isAlbumTagEditing, selectedAlbum]);

  useEffect(() => {
    if (!detailTrack) return;
    setTrackTagDraft(makeTrackTagDraft(detailTrack, detailAlbum));
    setEditingTrackTag(null);
    setTrackTagMessage(null);
    setArtworkDraftPath("");
    setArtworkPreviewSrc("");
  }, [detailAlbum?.id, detailTrack?.id]);

  useEffect(() => {
    return () => {
      clearTrackLongPress();
      clearSuppressedTrackClick();
    };
  }, []);

  async function refreshLibrary({ resetPlayback = false }: { resetPlayback?: boolean } = {}) {
    try {
      if (resetPlayback) setLibraryInfo({ key: "status.libraryLoadOpening" });
      const snapshot = await loadLibrarySnapshot();
      if (resetPlayback) {
        setLibraryInfo({
          key: "status.libraryLoadApplying",
          values: {
            albums: snapshot.albums.length,
            tracks: snapshot.albums.reduce((total, album) => total + album.tracks.length, 0),
          },
        });
        await waitForNextPaint();
      }
      applyLibrarySnapshot(snapshot, { resetPlayback });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function changeMcpEnabled(enabled: boolean) {
    setIsMcpEnabled(enabled);
    setMcpError(null);

    try {
      const settings = await setMcpEnabled(enabled);
      setIsMcpEnabled(settings.enabled);
      setMcpUrl(settings.url);
    } catch (error) {
      setIsMcpEnabled(!enabled);
      setMcpError(String(error));
    }
  }

  function changeLibrarySidebarSectionOpen(section: LibrarySidebarSection, isOpen: boolean) {
    setLibrarySidebarSectionState((state) => ({
      ...state,
      [section]: isOpen,
    }));
  }

  function applyLibrarySnapshot(snapshot: LibrarySnapshot, options: { resetPlayback: boolean }) {
    // Sidecar changes can leave both the track ID and the audio file unchanged.
    lyricsGeneration.current++;
    setTrackLyricsById({});
    setAlbums(snapshot.albums);
    setAnalysisLibraryPath(snapshot.lastScanPath ?? "");
    setLibraryRevision((revision) => revision + 1);
    applyPlaylistSnapshot(snapshot);
    playbackSessionReadyRef.current = true;
    if (options.resetPlayback) {
      clearRemoteAudioAnalysisPacketCache();
      const restoredSelectedAlbumId = getInitialAlbumId(snapshot.albums, storedPlaybackPreferences.selectedAlbumId);
      const restoredSession = restorePlaybackSession(savedPlaybackSession, snapshot.albums, snapshot.playlists);
      setSelectedAlbumId(restoredSelectedAlbumId);
      if (restoredSession) {
        setPlaybackAlbumId(restoredSession.albumId);
        setPlaybackPlaylistId(restoredSession.playlistId);
        setEditedQueue(restoredSession.queueTrackIds, restoredSession.currentIndex);
        pendingPlaybackPositionRef.current = restoredSession.track
          ? { trackId: restoredSession.track.id, seconds: restoredSession.position }
          : null;
        setCurrentTrack(restoredSession.track);
        setIsPlaying(false);
        setLibraryLoadedInfo(snapshot);
        return;
      }
      const restoredPlaybackAlbumId =
        getInitialAlbumId(snapshot.albums, storedPlaybackPreferences.playbackAlbumId) ?? restoredSelectedAlbumId;
      setPlaybackAlbumId(restoredPlaybackAlbumId);
      setPlaybackPlaylistId(null);
      const restoredTrack = getInitialTrack(snapshot.albums, restoredPlaybackAlbumId);
      const restoredAlbum = snapshot.albums.find((album) => album.id === restoredPlaybackAlbumId);
      setCurrentTrack(restoredTrack);
      if (restoredAlbum) {
        setPlaybackQueueTrackIds(getAlbumQueueTracks(restoredAlbum, isShuffle, restoredTrack).map((track) => track.id));
      }
    } else {
      setCurrentTrack((track) => {
        if (!track) return null;
        return findTrackByIdInLibrary(snapshot.albums, track.id) ?? track;
      });
    }
    setLibraryLoadedInfo(snapshot);
  }

  function applyPlaylistSnapshot(snapshot: LibrarySnapshot) {
    setPlaylists(snapshot.playlists ?? []);
    setSelectedPlaylistId((playlistId) =>
      playlistId && snapshot.playlists?.some((playlist) => playlist.id === playlistId) ? playlistId : null,
    );
    setLibraryPath(snapshot.lastScanPath ?? "");
    setLibraryLoadedInfo(snapshot);
  }

  function applyPlaylistUpdate(updatedPlaylist: Playlist) {
    setPlaylists((currentPlaylists) =>
      currentPlaylists.map((playlist) =>
        playlist.id === updatedPlaylist.id ? updatedPlaylist : playlist,
      ),
    );
  }

  function setLibraryLoadedInfo(snapshot: LibrarySnapshot) {
    setLibraryInfo(
      snapshot.albums.length > 0
        ? { key: "status.loadedAlbums", values: { count: snapshot.albums.length, databasePath: snapshot.databasePath } }
        : { key: "status.noAlbumsIndexed", values: { databasePath: snapshot.databasePath } },
    );
  }

  function sendRemoteCommand(commandType: QueuedRemotePlayerCommand["commandType"], payload?: Record<string, unknown>) {
    if (!isBrowserBackendRuntime) return false;
    void sendRemotePlayerCommand(commandType, payload).catch((error: unknown) => {
      setPlaybackError(String(error));
    });
    return true;
  }

  function findTrackById(trackId: EntityId | null) {
    return findTrackByIdInLibrary(albums, trackId);
  }

  function findAlbumByTrackId(trackId: EntityId | null) {
    return findAlbumByTrackIdInLibrary(albums, trackId);
  }

  function findTracksByIds(trackIds: EntityId[]) {
    return findTracksByIdsInLibrary(albums, trackIds);
  }

  function applyTrackUserState(trackId: EntityId, isFavorite: boolean, rating: number | null) {
    setAlbums((currentAlbums) =>
      currentAlbums.map((album) => ({
        ...album,
        tracks: album.tracks.map((track) =>
          track.id === trackId
            ? {
                ...track,
                isFavorite,
                rating,
              }
            : track,
        ),
      })),
    );
    setCurrentTrack((track) => (track?.id === trackId ? { ...track, isFavorite, rating } : track));
  }

  function applyRemotePlayerState(
    state: RemotePlayerState,
    timing: RemotePlayerTiming | null = null,
  ) {
    const now = performance.now();
    const previousClock = remotePlaybackClockRef.current;
    const previousRemoteState = lastRemotePlayerStateRef.current;
    const stateAgeSeconds = state.isPlaying && timing
      ? getRemotePlayerStateAgeSeconds(timing, remotePlayerStateTransitDelayMaxSeconds)
      : 0;
    const correctedStateTime = state.currentTime + stateAgeSeconds;
    const isSameTrack = previousClock?.trackId === state.currentTrackId;
    const isRepeatedRemoteTime =
      previousRemoteState?.trackId === state.currentTrackId &&
      previousRemoteState.isPlaying === state.isPlaying &&
      Math.abs(previousRemoteState.currentTime - state.currentTime) < 0.001;
    const estimatedTime = estimateRemotePlaybackTime(previousClock, now);
    const shouldKeepEstimatedTime = Boolean(isSameTrack && previousClock?.isPlaying && state.isPlaying) && (
      Math.abs(correctedStateTime - estimatedTime) < remotePlaybackClockSnapThresholdSeconds ||
      (isRepeatedRemoteTime && correctedStateTime < estimatedTime - staleRemotePlayerStateToleranceSeconds)
    );
    const syncedCurrentTime = shouldKeepEstimatedTime ? estimatedTime : correctedStateTime;

    if (previousClock?.trackId !== state.currentTrackId) {
      resetAudioAnalysisLoad();
    }
    lastRemotePlayerStateRef.current = {
      currentTime: state.currentTime,
      isPlaying: state.isPlaying,
      trackId: state.currentTrackId,
    };
    if (playbackAlbumId !== state.playbackAlbumId) {
      setPlaybackAlbumId(state.playbackAlbumId);
    }
    if (playbackPlaylistId !== state.playbackPlaylistId) {
      setPlaybackPlaylistId(state.playbackPlaylistId);
    }

    const syncedTrack = findTrackById(state.currentTrackId);
    if (currentTrack?.id !== syncedTrack?.id) {
      setCurrentTrack(syncedTrack);
    }
    if (!areEntityIdArraysEqual(playbackQueueTrackIds, state.queueTrackIds)) {
      setPlaybackQueueTrackIds(state.queueTrackIds, state.queueIndex ?? null);
    } else if (state.queueIndex != null && state.queueTrackIds[state.queueIndex] === state.currentTrackId
      && queueIndexHintRef.current !== state.queueIndex) {
      queueIndexHintRef.current = state.queueIndex;
      setQueueIndexHint(state.queueIndex);
    }

    if (isPlaying !== state.isPlaying) {
      setIsPlaying(state.isPlaying);
    }
    if (isShuffle !== state.isShuffle) {
      setIsShuffle(state.isShuffle);
    }

    const syncedRepeatMode = isRepeatMode(state.repeatMode) ? state.repeatMode : "off";
    if (repeatMode !== syncedRepeatMode) {
      setRepeatMode(syncedRepeatMode);
    }

    remotePlaybackClockRef.current = {
      currentTime: syncedCurrentTime,
      isPlaying: state.isPlaying,
      receivedAt: now,
      trackId: state.currentTrackId,
    };
    if (!state.currentTrackId || !state.isPlaying) {
      clearAudioAnalysisPacket();
    }
    playerBarRef.current?.seekTo(syncedCurrentTime, "remote-sync");
    if (Math.abs((playerBarRef.current?.getVolume() ?? 0.85) - state.volume) > 0.001) {
      setVolume(state.volume, "remote-sync");
    }
  }

  function notifyLibraryChanged() {
    void sendRemotePlayerCommand("refresh-library").catch((error: unknown) => {
      setPlaybackError(String(error));
    });
  }

  function notifyPlaylistChanged(playlistId: EntityId) {
    void sendRemotePlayerCommand("refresh-playlist", { playlistId }).catch((error: unknown) => {
      setPlaybackError(String(error));
    });
  }

  async function refreshPlaylist(playlistId: EntityId) {
    try {
      if (!hasRealBackend) return;
      const updatedPlaylist = await loadPlaylist(playlistId);
      applyPlaylistUpdate(updatedPlaylist);
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function handleScan() {
    if (!hasRealBackend) {
      setLibraryInfo({ key: "status.desktopOnly" });
      return;
    }

    const normalizedPath = libraryPath.trim();
    if (!normalizedPath) {
      setLibraryInfo({ key: "status.enterFolder" });
      return;
    }

    try {
      setIsScanning(true);
      const summary = await scanMusicFolder(normalizedPath);
      await refreshLibrary();
      notifyLibraryChanged();
      setLibraryInfo({
        key: "status.scanComplete",
        values: { albums: summary.albums, tracks: summary.importedTracks, libraryPath: summary.libraryPath },
      });
      setIsLibrarySettingsOpen(false);
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    } finally {
      setIsScanning(false);
    }
  }

  async function handleCheckForUpdate() {
    setIsCheckingForUpdate(true);
    setUpdateInfo({ key: "updates.checking" });

    try {
      const result = await checkAppUpdate();
      if (result.status === "unsupported") {
        setAvailableAppUpdate(null);
        setUpdateInfo({ key: "updates.desktopOnly" });
      } else if (result.status === "none") {
        setAvailableAppUpdate(null);
        setUpdateInfo({ key: "updates.none" });
      } else {
        setAvailableAppUpdate(result);
        setUpdateInfo({ key: "updates.available", values: { version: result.version } });
        setIsCheckingForUpdate(false);
        await confirmAndInstallAppUpdate(result);
      }
    } catch (error) {
      setUpdateInfo(toI18nError(error));
    } finally {
      setHasCheckedForUpdate(true);
      setIsCheckingForUpdate(false);
    }
  }

  async function handleInstallAvailableUpdate() {
    if (availableAppUpdate) await confirmAndInstallAppUpdate(availableAppUpdate);
  }

  async function confirmAndInstallAppUpdate(appUpdate: AvailableAppUpdate) {
    const shouldInstall = await confirmDialog(t("updates.confirmMessage", { version: appUpdate.version }), {
      cancelLabel: t("updates.confirmLater"),
      kind: "info",
      okLabel: t("updates.confirmInstall"),
      title: t("updates.confirmTitle"),
    });

    if (!shouldInstall) {
      setUpdateInfo({ key: "updates.postponed", values: { version: appUpdate.version } });
      return;
    }

    setIsCheckingForUpdate(true);
    setUpdateInfo({ key: "updates.installing" });
    try {
      const installResult = await installAppUpdate(appUpdate.update);
      setAvailableAppUpdate(null);
      setUpdateInfo({ key: "updates.installed", values: { version: installResult.version } });
    } catch (error) {
      setUpdateInfo(toI18nError(error));
    } finally {
      setIsCheckingForUpdate(false);
    }
  }

  async function handleChooseFolder() {
    if (!isTauriRuntime) {
      setLibraryInfo({ key: "status.desktopOnly" });
      return;
    }

    try {
      const selectedPath = await openDialog({
        defaultPath: libraryPath || undefined,
        directory: true,
        multiple: false,
      });

      if (typeof selectedPath === "string") {
        setLibraryPath(selectedPath);
      }
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  const selectAlbum = useCallback((album: Album) => {
    setSelectedAlbumId(album.id);
    setSelectedPlaylistId(null);
    setSelectedTrackId(null);
    setIsAlbumTagEditing(false);
    setAlbumTagMessage(null);
  }, []);

  const selectPlaylist = useCallback((playlist: Playlist) => {
    setSelectedPlaylistId(playlist.id);
    setSelectedTrackId(null);
    setIsAlbumTagEditing(false);
    setAlbumTagMessage(null);
  }, []);

  const playAlbum = useCallback((album: Album, options: { selectAlbum?: boolean } = {}) => {
    const shouldSelectAlbum = options.selectAlbum ?? true;
    const nextQueue = getAlbumQueueTracks(album, isShuffle);
    const firstTrack = nextQueue[0] ?? null;
    const queueTrackIds = nextQueue.map((track) => track.id);
    if (sendRemoteCommand("play-album", { albumId: album.id, isShuffle, queueTrackIds })) return;

    if (shouldSelectAlbum) setSelectedAlbumId(album.id);
    setPlaybackAlbumId(album.id);
    setPlaybackPlaylistId(null);
    setPlaybackQueueTrackIds(queueTrackIds);
    setCurrentTrack(firstTrack);
    if (currentTrack?.id === firstTrack?.id) seekTo(0);
    setListeningEpisodeVersion((version) => version + 1);
    playerBarRef.current?.resetPosition();
    setIsPlaying(Boolean(firstTrack));
  }, [isShuffle]);

  const playTrack = useCallback((track: Track, albumId = selectedAlbumId) => {
    const album = albums.find((album) => album.id === albumId) ?? findAlbumByTrackId(track.id);
    const nextQueue = album ? getAlbumQueueTracks(album, isShuffle, track) : [track];
    const queueTrackIds = nextQueue.map((track) => track.id);
    if (sendRemoteCommand("play-track", { albumId, trackId: track.id, isShuffle, queueTrackIds })) return;

    setPlaybackAlbumId(album?.id ?? albumId);
    setPlaybackPlaylistId(null);
    setPlaybackQueueTrackIds(queueTrackIds);
    setCurrentTrack(track);
    if (currentTrack?.id === track.id) seekTo(0);
    setListeningEpisodeVersion((version) => version + 1);
    setIsPlaying(true);
  }, [albums, isShuffle, selectedAlbumId]);

  const playPlaylistTrack = useCallback((track: Track, playlist: Playlist, sourceIndex: number) => {
    const album = findAlbumByTrackId(track.id);
    const nextQueue = getToggledQueueTracks(playlist.tracks, isShuffle, track, sourceIndex);
    const queueTrackIds = nextQueue.map((queueTrack) => queueTrack.id);
    const queueIndex = isShuffle ? 0 : sourceIndex;
    if (sendRemoteCommand("play-track", {
      albumId: album?.id ?? null,
      playlistId: playlist.id,
      trackId: track.id,
      isShuffle,
      queueTrackIds,
      queueIndex,
    })) return;

    setPlaybackAlbumId(album?.id ?? null);
    setPlaybackPlaylistId(playlist.id);
    setPlaybackQueueTrackIds(queueTrackIds, queueIndex);
    setCurrentTrack(track);
    if (currentTrack?.id === track.id) seekTo(0);
    setListeningEpisodeVersion((version) => version + 1);
    playerBarRef.current?.resetPosition();
    setIsPlaying(true);
  }, [albums, isShuffle]);

  const playPlaylist = useCallback((playlist: Playlist) => {
    const queueTracks = getToggledQueueTracks(playlist.tracks, isShuffle, null);
    const firstTrack = queueTracks[0] ?? null;
    if (!firstTrack) return;
    const firstAlbum = firstTrack ? findAlbumByTrackId(firstTrack.id) : null;
    const queueTrackIds = queueTracks.map((track) => track.id);
    if (sendRemoteCommand("play-track", {
      albumId: firstAlbum?.id ?? null,
      playlistId: playlist.id,
      trackId: firstTrack.id,
      isShuffle,
      queueTrackIds,
      queueIndex: 0,
    })) return;

    setPlaybackAlbumId(firstAlbum?.id ?? null);
    setPlaybackPlaylistId(playlist.id);
    setPlaybackQueueTrackIds(queueTrackIds, 0);
    setCurrentTrack(firstTrack);
    if (currentTrack?.id === firstTrack.id) seekTo(0);
    setListeningEpisodeVersion((version) => version + 1);
    playerBarRef.current?.resetPosition();
    setIsPlaying(Boolean(firstTrack));
  }, [albums, isShuffle]);

  async function createEmptyPlaylist(name = t("playlists.defaultName")) {
    const playlistName = name.trim();
    if (!playlistName) {
      setLibraryInfo({ key: "status.emptyPlaylistName" });
      return;
    }

    try {
      if (!hasRealBackend) {
        const playlistId = `mock-playlist-${Date.now()}`;
        setPlaylists((currentPlaylists) => [
          ...currentPlaylists,
          {
            id: playlistId,
            name: playlistName,
            filePath: "",
            artworkPath: null,
            missingTrackPaths: [],
            trackCount: 0,
            tracks: [],
          },
        ]);
        setSelectedPlaylistId(playlistId);
        setLibraryInfo({ key: "status.playlistSaved" });
        return;
      }

      const previousPlaylistIds = new Set(playlists.map((playlist) => playlist.id));
      const snapshot = await createPlaylist(playlistName);
      applyPlaylistSnapshot(snapshot);
      setSelectedPlaylistId(
        snapshot.playlists.find((playlist) => !previousPlaylistIds.has(playlist.id))?.id ??
          snapshot.playlists[snapshot.playlists.length - 1]?.id ??
          null,
      );
      notifyLibraryChanged();
      setLibraryInfo({ key: "status.playlistSaved" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function addTrackToSelectedPlaylist(track: Track, playlist: Playlist) {
    try {
      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) =>
          currentPlaylists.map((currentPlaylist) => {
            if (currentPlaylist.id !== playlist.id || currentPlaylist.tracks.some((playlistTrack) => playlistTrack.id === track.id)) {
              return currentPlaylist;
            }
            const tracks = [...currentPlaylist.tracks, track];
            return {
              ...currentPlaylist,
              trackCount: tracks.length,
              tracks,
            };
          }),
        );
        setLibraryInfo({ key: "status.playlistTrackAdded" });
        return;
      }

      const snapshot = await addTrackToPlaylist(playlist.id, track.id);
      applyPlaylistSnapshot(snapshot);
      notifyLibraryChanged();
      setLibraryInfo({ key: "status.playlistTrackAdded" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function addTracksToSelectedPlaylist(tracks: Track[], playlist: Playlist) {
    const trackIds = tracks.map((track) => track.id);
    if (trackIds.length === 0) return;

    try {
      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) =>
          currentPlaylists.map((currentPlaylist) => {
            if (currentPlaylist.id !== playlist.id) return currentPlaylist;
            const existingIds = new Set(currentPlaylist.tracks.map((track) => String(track.id)));
            const nextTracks = [
              ...currentPlaylist.tracks,
              ...tracks.filter((track) => !existingIds.has(String(track.id))),
            ];
            return { ...currentPlaylist, trackCount: nextTracks.length, tracks: nextTracks };
          }),
        );
        setLibraryInfo({ key: "status.playlistTrackAdded" });
        return;
      }

      const snapshot = await addTracksToPlaylist(playlist.id, trackIds);
      applyPlaylistSnapshot(snapshot);
      setSelectedPlaylistId(playlist.id);
      notifyLibraryChanged();
      setLibraryInfo({ key: "status.playlistTrackAdded" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function renameSelectedPlaylist(playlist: Playlist, name: string) {
    const playlistName = name.trim();
    if (!playlistName) {
      setLibraryInfo({ key: "status.emptyPlaylistName" });
      return;
    }

    try {
      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) =>
          currentPlaylists.map((currentPlaylist) =>
            currentPlaylist.id === playlist.id ? { ...currentPlaylist, name: playlistName } : currentPlaylist,
          ),
        );
        setLibraryInfo({ key: "status.playlistSaved" });
        return;
      }

      const snapshot = await renamePlaylist(playlist.id, playlistName);
      applyPlaylistSnapshot(snapshot);
      setSelectedPlaylistId(playlist.id);
      notifyLibraryChanged();
      setLibraryInfo({ key: "status.playlistSaved" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function deleteSelectedPlaylist(playlist: Playlist) {
    try {
      const message = t("playlists.deleteConfirm", { playlist: playlist.name, count: playlist.trackCount });
      const confirmed = isTauriRuntime && !isMockDataRuntime
        ? await confirmDialog(message, {
            title: t("playlists.deleteConfirmTitle"),
            kind: "warning",
            okLabel: t("playlists.deleteConfirmAction"),
            cancelLabel: t("tags.cancel"),
          })
        : window.confirm(message);
      if (!confirmed) return;
      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) => currentPlaylists.filter((currentPlaylist) => currentPlaylist.id !== playlist.id));
        setSelectedPlaylistId(null);
        setPlaybackPlaylistId((playlistId) => (playlistId === playlist.id ? null : playlistId));
        setLibraryInfo({ key: "status.playlistDeleted" });
        return;
      }

      const snapshot = await deletePlaylist(playlist.id);
      applyPlaylistSnapshot(snapshot);
      setSelectedPlaylistId(null);
      setPlaybackPlaylistId((playlistId) => (playlistId === playlist.id ? null : playlistId));
      notifyLibraryChanged();
      setLibraryInfo({ key: "status.playlistDeleted" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function saveTrackIdsAsPlaylist(trackIds: EntityId[], name: string): Promise<boolean> {
    const playlistName = name.trim();
    if (!playlistName || trackIds.length === 0) return false;
    try {
      if (!hasRealBackend) {
        const tracks = findTracksByIds(trackIds);
        const playlist: Playlist = {
          id: `saved-${Date.now()}`,
          name: playlistName,
          filePath: "",
          trackCount: tracks.length,
          missingTrackPaths: [],
          tracks,
        };
        setPlaylists((current) => [...current, playlist]);
      } else {
        const snapshot = await createPlaylistWithTracks(playlistName, [...trackIds]);
        applyPlaylistSnapshot(snapshot);
        notifyLibraryChanged();
      }
      setLibraryInfo({ key: "status.playlistSaved" });
      return true;
    } catch (error) {
      setLibraryInfo(toI18nError(error));
      return false;
    }
  }

  async function removeTrackFromSelectedPlaylist(playlist: Playlist, trackIndex: number) {
    try {
      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) =>
          currentPlaylists.map((currentPlaylist) => {
            if (currentPlaylist.id !== playlist.id) return currentPlaylist;
            const displayIndex = currentPlaylist.trackIndexes?.indexOf(trackIndex) ?? trackIndex;
            if (displayIndex < 0 || displayIndex >= currentPlaylist.tracks.length) return currentPlaylist;
            const tracks = currentPlaylist.tracks.filter((_, index) => index !== displayIndex);
            const trackIndexes = currentPlaylist.trackIndexes
              ?.filter((_, index) => index !== displayIndex)
              .map((sourceIndex) => sourceIndex > trackIndex ? sourceIndex - 1 : sourceIndex);
            return {
              ...currentPlaylist,
              trackCount: Math.max(0, currentPlaylist.trackCount - 1),
              trackIndexes,
              tracks,
            };
          }),
        );
        setLibraryInfo({ key: "status.playlistTrackRemoved" });
        return;
      }

      const updatedPlaylist = await removePlaylistTrack(playlist.id, trackIndex);
      applyPlaylistUpdate(updatedPlaylist);
      setSelectedPlaylistId(playlist.id);
      notifyPlaylistChanged(playlist.id);
      setLibraryInfo({ key: "status.playlistTrackRemoved" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function reorderTrackInSelectedPlaylist(playlist: Playlist, fromIndex: number, toIndex: number) {
    try {
      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) =>
          currentPlaylists.map((currentPlaylist) => {
            if (currentPlaylist.id !== playlist.id) return currentPlaylist;
            const tracks = [...currentPlaylist.tracks];
            const [track] = tracks.splice(fromIndex, 1);
            if (!track) return currentPlaylist;
            tracks.splice(toIndex, 0, track);
            return { ...currentPlaylist, tracks };
          }),
        );
        setLibraryInfo({ key: "status.playlistSaved" });
        return;
      }

      const snapshot = await reorderPlaylistTrack(playlist.id, fromIndex, toIndex);
      applyPlaylistSnapshot(snapshot);
      setSelectedPlaylistId(playlist.id);
      notifyLibraryChanged();
      setLibraryInfo({ key: "status.playlistSaved" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    }
  }

  async function reloadSelectedPlaylist() {
    if (selectedPlaylist) await refreshPlaylist(selectedPlaylist.id);
  }

  function openAlbumFromPlaylist(album: Album) {
    setAlbumViewMode("large");
    selectAlbum(album);
  }

  function openPlaylistAddTracks() {
    setAlbumViewMode("large");
    setSelectedPlaylistId(null);
  }

  const playQueuedTrack = useCallback((track: Track, index?: number) => {
    const nextIndex = index ?? queueTrackIds.indexOf(track.id);
    const albumId = findAlbumByTrackId(track.id)?.id ?? playbackAlbum?.id ?? selectedAlbumId;
    const playlistId = playbackPlaylist?.id ?? null;
    if (sendRemoteCommand("play-track", { albumId, playlistId, trackId: track.id, isShuffle, queueTrackIds, queueIndex: nextIndex })) return;

    startQueuedTrack(track, nextIndex);
  }, [albums, currentTrack?.id, isShuffle, playbackAlbum, playbackPlaylist, queueTrackIds, selectedAlbumId]);

  function startQueuedTrack(track: Track, index: number, autoplay = true, resetFailures = true) {
    if (autoplay) setListeningEpisodeVersion((version) => version + 1);
    if (resetFailures) failedPlaybackIndicesRef.current.clear();
    pendingPlaybackPositionRef.current = null;
    queueIndexHintRef.current = index;
    setQueueIndexHint(index);
    setPlaybackAlbumId(findAlbumByTrackId(track.id)?.id ?? playbackAlbumId);
    const audio = audioRef.current;
    if (currentTrack?.id === track.id) {
      seekTo(0);
      if (autoplay && isPlaying && audio?.getAttribute("src")) {
        void playHtmlAudio(audio).catch((error: unknown) => setPlaybackError(String(error)));
      }
    }
    setCurrentTrack(track);
    playerBarRef.current?.resetPosition();
    setIsPlaying(autoplay);
  }

  function replacePlaybackQueue(trackIds: EntityId[], trackId?: EntityId | null, position: number | null = 0, autoplay = true, playlistId: EntityId | null = null, queueIndex: number | null = null) {
    const tracks = findTracksByIds(trackIds);
    const nextIds = tracks.map((track) => track.id);
    const nextIndex = trackId != null
      ? getActiveQueueIndex(nextIds, trackId, queueIndex)
      : 0;
    const first = tracks[nextIndex];
    if (!first) return;
    setPlaybackPlaylistId(playlistId);
    setEditedQueue(nextIds, nextIndex);
    if (position === null && first.id === currentTrack?.id) {
      failedPlaybackIndicesRef.current.clear();
      setIsPlaying(autoplay);
      return;
    }
    startQueuedTrack(first, nextIndex, autoplay);
    if (position !== null && position > 0) {
      if (first.id === currentTrack?.id) playerBarRef.current?.seekTo(position, "handoff");
      else pendingPlaybackPositionRef.current = { trackId: first.id, seconds: position };
    }
  }

  function playTrackIds(trackIds: EntityId[]) {
    const knownIds = findTracksByIds(trackIds).map((track) => track.id);
    if (knownIds.length === 0 || sendRemoteCommand("set-queue", { queueTrackIds: knownIds, isPlaying: true, preservePosition: true })) return;
    replacePlaybackQueue(knownIds, null, null);
  }

  function enqueueTrackIds(trackIds: EntityId[], placement: QueuePlacement = "end") {
    const additions = findTracksByIds(trackIds).map((track) => track.id);
    if (additions.length === 0 || sendRemoteCommand("append-queue", { queueTrackIds: additions, placement })) return;
    const before = playbackQueueTrackIdsRef.current;
    const activeIndex = getActiveQueueIndex(before, currentTrack?.id ?? null, queueIndexHintRef.current);
    const nextQueue = insertQueueTracks(before, additions, activeIndex, placement);
    failedPlaybackIndicesRef.current.clear();
    setEditedQueue(nextQueue, activeIndex);
    if (!currentTrack) {
      const first = findTrackById(nextQueue[0]);
      if (first) startQueuedTrack(first, 0, false);
    }
  }

  function moveQueuedTrack(from: number, to: number) {
    if (isBrowserBackendRuntime) return;
    const change = moveQueueTrack(queueTrackIds, from, to, currentTrackIndex);
    if (change.queue === queueTrackIds) return;
    failedPlaybackIndicesRef.current.clear();
    setEditedQueue([...change.queue], change.currentIndex);
  }

  function removeQueuedTrack(index: number) {
    if (isBrowserBackendRuntime || !queue[index]) return;
    const next = queue.filter((_, trackIndex) => trackIndex !== index);
    const nextIndex = index === currentTrackIndex
      ? Math.min(index, next.length - 1)
      : currentTrackIndex - Number(index < currentTrackIndex);
    failedPlaybackIndicesRef.current.clear();
    setEditedQueue(next.map((track) => track.id), nextIndex);
    if (index !== currentTrackIndex) return;
    const replacement = next[nextIndex];
    if (replacement) startQueuedTrack(replacement, nextIndex, isPlaying);
    else {
      setCurrentTrack(null);
      setPlaybackPlaylistId(null);
      setIsPlaying(false);
    }
  }

  function selectTrack(track: Track) {
    if (suppressedTrackClickRef.current?.trackId === track.id) {
      clearSuppressedTrackClick();
      return;
    }

    setSelectedTrackId(track.id);
  }

  const openTrackDetail = useCallback((track: Track, tab: "info" | "lyrics" | "artwork" = "info") => {
    setDetailTrackId(track.id);
    setTrackDetailTab(tab);
    if (tab === "lyrics") {
      void loadTrackLyrics(track, true);
    }
  }, [trackLyricsById]);

  const openTrackLyrics = useCallback((track: Track) => {
    openTrackDetail(track, "lyrics");
  }, [openTrackDetail]);

  const openSelectedAlbumArtworkEditor = useCallback(() => {
    const track = selectedAlbum?.tracks[0];
    if (!track) return;
    openTrackDetail(track, "artwork");
  }, [openTrackDetail, selectedAlbum]);

  function clearTrackLongPress() {
    const longPress = trackLongPressRef.current;
    if (longPress) window.clearTimeout(longPress.timerId);
    trackLongPressRef.current = null;
  }

  function clearSuppressedTrackClick() {
    const suppressedClick = suppressedTrackClickRef.current;
    if (suppressedClick) window.clearTimeout(suppressedClick.timerId);
    suppressedTrackClickRef.current = null;
  }

  function suppressTrackClick(trackId: EntityId) {
    clearSuppressedTrackClick();
    suppressedTrackClickRef.current = {
      timerId: window.setTimeout(clearSuppressedTrackClick, 1000),
      trackId,
    };
  }

  function startTrackLongPress(event: PointerEvent<HTMLButtonElement>, track: Track) {
    if (event.pointerType !== "touch") return;

    clearTrackLongPress();
    const pointerX = event.clientX;
    const pointerY = event.clientY;
    const timerId = window.setTimeout(() => {
      trackLongPressRef.current = null;
      suppressTrackClick(track.id);
      openTrackDetail(track);
    }, trackLongPressDelayMs);

    trackLongPressRef.current = {
      pointerX,
      pointerY,
      timerId,
      trackId: track.id,
    };
  }

  function moveTrackLongPress(event: PointerEvent<HTMLButtonElement>, track: Track) {
    if (event.pointerType !== "touch") return;

    const longPress = trackLongPressRef.current;
    if (!longPress || longPress.trackId !== track.id) return;

    const moveDistance = Math.hypot(event.clientX - longPress.pointerX, event.clientY - longPress.pointerY);
    if (moveDistance > trackLongPressMoveTolerance) clearTrackLongPress();
  }

  function finishTrackLongPress(event: PointerEvent<HTMLButtonElement>) {
    if (event.pointerType === "touch") clearTrackLongPress();
  }

  async function loadTrackLyrics(track: Track, allowSidecar = false) {
    const canLoadSidecar = allowSidecar && isTauriRuntime && hasRealBackend;
    if (!track.hasLyrics && !track.lyrics?.trim()) {
      if (!canLoadSidecar) return;
    }

    if (track.id in trackLyricsById && (!canLoadSidecar || trackLyricsById[String(track.id)])) return;

    if (!hasRealBackend) {
      setTrackLyricsById((current) => ({ ...current, [String(track.id)]: track.lyrics ?? null }));
      return;
    }

    const generation = lyricsGeneration.current;
    try {
      const lyrics = await loadTrackLyricsFromRepository(track.id);
      if (generation !== lyricsGeneration.current) return;
      setTrackLyricsById((current) => ({ ...current, [String(track.id)]: lyrics }));
    } catch (error) {
      if (generation !== lyricsGeneration.current) return;
      setTrackTagMessage(toI18nError(error));
      setTrackLyricsById((current) => ({ ...current, [String(track.id)]: null }));
    }
  }

  function changeTrackDetailTab(tab: "info" | "lyrics" | "artwork") {
    setTrackDetailTab(tab);
    if (tab === "lyrics" && detailTrack) {
      void loadTrackLyrics(detailTrack, true);
    }
  }

  useEffect(() => {
    if (!currentTrack) return;
    void loadTrackLyrics(currentTrack);
  }, [currentTrack]);

  useEffect(() => {
    if (trackDetailTab === "lyrics" && detailTrack) void loadTrackLyrics(detailTrack, true);
  }, [albums]);

  function closeTrackDetail() {
    if (isSavingTrackTags || isSavingArtwork) return;
    setDetailTrackId(null);
    setTrackDetailTab("info");
    setEditingTrackTag(null);
    setTrackTagMessage(null);
    setArtworkDraftPath("");
    setArtworkPreviewSrc("");
  }

  function togglePlayback() {
    if (sendRemoteCommand("toggle-playback")) return;

    if (!currentTrack && selectedAlbum) {
      playAlbum(selectedAlbum);
      return;
    }
    if (isPlaying) setIsPlaying(false);
    else resumeCurrentTrack();
  }

  function playPlayback() {
    if (sendRemoteCommand("play")) return;

    if (!currentTrack && selectedAlbum) {
      playAlbum(selectedAlbum);
      return;
    }
    resumeCurrentTrack();
  }

  function resumeCurrentTrack() {
    failedPlaybackIndicesRef.current.clear();
    if (isTauriRuntime && currentTrack?.filePath && (!audioSourceKey || audioRef.current?.error)) {
      reloadAudioSource((request) => request + 1);
    }
    setIsPlaying(Boolean(currentTrack));
  }

  function pausePlayback() {
    if (sendRemoteCommand("pause")) return;

    setIsPlaying(false);
  }

  function playPreviousTrack() {
    if (sendRemoteCommand("previous")) return;

    if (queue.length === 0) return;
    if ((playerBarRef.current?.getCurrentTime() ?? 0) > 3) {
      seekTo(0);
      return;
    }

    const previousIndex = currentTrackIndex > 0 ? currentTrackIndex - 1 : queue.length - 1;
    const previousTrack = queue[previousIndex];
    if (!previousTrack) return;

    startQueuedTrack(previousTrack, previousIndex);
  }

  function playNextTrack(options: { autoplay?: boolean } = {}) {
    if (sendRemoteCommand("next")) return;

    if (queue.length === 0) return;
    const nextIndex = getNextTrackIndex({ currentTrackIndex, queue, repeatMode });
    const nextTrack = queue[nextIndex];
    if (!nextTrack) {
      setIsPlaying(false);
      seekTo(0);
      return;
    }

    startQueuedTrack(nextTrack, nextIndex, options.autoplay ?? true);
  }

  function handlePlaybackFailure(message: string) {
    setPlaybackError(message);
    if (!isPlaying || !playbackOptions.skipPlaybackErrors || isBrowserBackendRuntime || currentTrackIndex < 0) {
      setIsPlaying(false);
      return;
    }
    const failed = failedPlaybackIndicesRef.current;
    if (failed.has(currentTrackIndex)) return;
    failed.add(currentTrackIndex);
    const unavailableTracks = new Set([...failed].map((index) => queue[index]?.id));
    const nextIndex = queue.findIndex((track, index) => index > currentTrackIndex && !unavailableTracks.has(track.id));
    if (nextIndex < 0 || failed.size >= 5) {
      setIsPlaying(false);
      return;
    }
    const timer = sleepTimerRef.current;
    if (timer?.type === "album" && findAlbumByTrackId(queue[nextIndex].id)?.id !== timer.albumId) {
      setSleepTimer(null);
      setIsPlaying(false);
      return;
    }
    startQueuedTrack(queue[nextIndex], nextIndex, true, false);
  }

  function resolveEndedPlayback() {
    const state = playbackResolutionRef.current;
    const timer = sleepTimerRef.current;
    const albumTimerActive = timer?.type === "album";
    if (albumTimerActive && state) {
      const nextTrack = state.queue[state.currentTrackIndex + 1];
      const nextAlbum = nextTrack ? findAlbumByTrackId(nextTrack.id) : null;
      if (nextAlbum?.id !== timer.albumId) {
        setSleepTimer(null);
        setIsPlaying(false);
        seekTo(0);
        return;
      }
    }
    const resolution = resolveEndedTrack(
      albumTimerActive && state ? { ...state, repeatMode: "off" } : state,
      shuffleTracks,
    );

    if (resolution.type === "restart-track") {
      if (currentTrack) startQueuedTrack(currentTrack, currentTrackIndex);
      return;
    }

    if (resolution.type === "stop-at-start") {
      setIsPlaying(false);
      seekTo(0);
      return;
    }

    if (resolution.type === "play-track" && state) {
      const prepared = preparedAudioRef.current;
      if (prepared && prepared.sourceKey === resolution.track.filePath && !prepared.audio.error && prepared.audio.readyState >= 2
        && gaplessPlayerRef.current?.position(resolution.track.filePath) == null) {
        const userVolume = playerBarRef.current?.getVolume() ?? 0.85;
        const gain = playbackOptions.normalizeVolume ? playbackGainsRef.current.get(prepared.sourceKey) ?? 1 : 1;
        prepared.audio.volume = userVolume * gain;
        promotedAudioRef.current = prepared;
        void playHtmlAudio(prepared.audio).catch(() => {});
      }
      if (resolution.nextQueue) setPlaybackQueueTrackIds(resolution.nextQueue.map((track) => track.id), resolution.index, true);
      startQueuedTrack(resolution.track, resolution.index);
    }
  }

  function handleTrackEnded() {
    if (isPlaying) resolveEndedPlayback();
  }

  function changeSleepTimer(minutes: number | "album" | null) {
    if (minutes === "album") {
      const album = findAlbumByTrackId(currentTrack?.id ?? null);
      if (album) setSleepTimer({ type: "album", albumId: album.id });
    } else {
      setSleepTimer(minutes === null ? null : { type: "time", deadline: Date.now() + minutes * 60000, minutes });
    }
  }

  useEffect(() => {
    if (sleepTimer?.type !== "time") return;
    const expire = () => {
      if (sleepTimerRef.current !== sleepTimer) return;
      setIsPlaying(false);
      setSleepTimer(null);
    };
    const check = () => { if (Date.now() >= sleepTimer.deadline) expire(); };
    const timeout = window.setTimeout(expire, Math.max(0, sleepTimer.deadline - Date.now()));
    document.addEventListener("visibilitychange", check);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("visibilitychange", check);
    };
  }, [sleepTimer]);

  function cycleRepeatMode() {
    const nextRepeatMode = getNextRepeatMode(repeatMode);
    sendRemoteCommand("cycle-repeat", { repeatMode: nextRepeatMode });

    setRepeatMode(nextRepeatMode);
  }

  function changeShuffle(nextShuffle: boolean, source = "programmatic") {
    const albumForQueue = playbackAlbum ?? findAlbumByTrackId(currentTrack?.id ?? null);
    const sourceTracks = customQueueOrderRef.current
      ? findTracksByIds(customQueueOrderRef.current)
      : playbackPlaylist?.tracks ?? albumForQueue?.tracks ?? queue;
    const nextQueueTrackIds = getToggledQueueTracks(sourceTracks, nextShuffle, currentTrack).map((track) => track.id);

    if (source !== "remote-sync") {
      sendRemoteCommand("toggle-shuffle", { isShuffle: nextShuffle, queueTrackIds: nextQueueTrackIds });
    }

    setIsShuffle(nextShuffle);
    setPlaybackQueueTrackIds(nextQueueTrackIds, null, true);
  }

  function toggleShuffle() {
    changeShuffle(!isShuffle);
  }

  function changePlaying(isNextPlaying: boolean) {
    if (sendRemoteCommand(isNextPlaying ? "play" : "pause")) return;

    setIsPlaying(isNextPlaying);
  }

  function toggleMute() {
    if (sendRemoteCommand("toggle-mute")) return;

    playerBarRef.current?.toggleMute();
  }

  function stepVolume(delta: number) {
    if (sendRemoteCommand("volume-step", { delta })) return;

    playerBarRef.current?.stepVolume(delta);
  }

  function seekTo(nextTime: number, source = "programmatic") {
    if (source !== "remote-sync" && sendRemoteCommand("seek", { time: nextTime })) return;

    playerBarRef.current?.seekTo(nextTime, source);
  }

  function setVolume(nextVolume: number, source = "programmatic") {
    const boundedVolume = Math.min(1, Math.max(0, nextVolume));
    if (source !== "remote-sync" && sendRemoteCommand("set-volume", { volume: boundedVolume })) return;

    playerBarRef.current?.setVolume(boundedVolume);
  }

  function jumpToAlbumLetter(letter: string) {
    const targetAlbum = getAlbumJumpTarget(filteredAlbums, letter, t);
    if (!targetAlbum) return;

    const albumsPanel = albumsPanelRef.current;
    const scrollContainer = albumsPanel?.querySelector<HTMLElement>(".albums-panel-main");
    const targetElement = albumsPanel?.querySelector<HTMLElement>(`[data-album-id="${targetAlbum.id}"]`);
    if (!scrollContainer || !targetElement) return;

    const containerTop = scrollContainer.getBoundingClientRect().top;
    const targetTop = targetElement.getBoundingClientRect().top;
    scrollContainer.scrollTo({
      top: scrollContainer.scrollTop + targetTop - containerTop,
      behavior: "smooth",
    });
  }

  function startAlbumPanelDrag(pointerY: number) {
    albumPanelDragStartRef.current = {
      hasDragged: false,
      isCollapsed: isAlbumPanelCollapsed,
      pointerY,
      scrollTop: albumPanelRef.current?.scrollTop ?? 0,
    };
  }

  function overscrollAlbumPanel(pointerY: number) {
    const dragStart = albumPanelDragStartRef.current;
    if (!dragStart) return;

    const dragDistance = pointerY - dragStart.pointerY;
    if (Math.abs(dragDistance) > albumPanelDragTolerance) dragStart.hasDragged = true;

    if (dragStart.isCollapsed && dragDistance < -albumPanelSwipeThreshold) {
      albumPanelDragStartRef.current = null;
      setIsAlbumPanelCollapsed(false);
    } else if (!dragStart.isCollapsed && dragDistance > dragStart.scrollTop + albumPanelSwipeThreshold) {
      albumPanelDragStartRef.current = null;
      setIsAlbumPanelCollapsed(true);
    }
  }

  function scrollAlbumPanel(deltaY: number) {
    const panel = albumPanelRef.current;
    if (isAlbumPanelCollapsed && deltaY > 18) {
      setIsAlbumPanelCollapsed(false);
    } else if (!isAlbumPanelCollapsed && (panel?.scrollTop ?? 0) + deltaY < -18) {
      setIsAlbumPanelCollapsed(true);
    }
  }

  function finishAlbumPanelDrag(pointerY: number) {
    const dragStart = albumPanelDragStartRef.current;
    albumPanelDragStartRef.current = null;
    if (!dragStart) return;

    const dragDistance = pointerY - dragStart.pointerY;
    if (!dragStart.hasDragged && Math.abs(dragDistance) <= albumPanelDragTolerance) return;

    if (dragDistance > dragStart.scrollTop + albumPanelSwipeThreshold) {
      setIsAlbumPanelCollapsed(true);
    } else if (dragDistance < -albumPanelSwipeThreshold) {
      setIsAlbumPanelCollapsed(false);
    }
  }

  function isAlbumPanelInteractiveTarget(target: EventTarget | null) {
    return target instanceof Element && Boolean(target.closest("button, a, input, select, textarea, [role='button']"));
  }

  function startAlbumPanelPointerDrag(event: PointerEvent<HTMLElement>) {
    if (isAlbumPanelInteractiveTarget(event.target)) return;

    event.currentTarget.setPointerCapture(event.pointerId);
    startAlbumPanelDrag(event.clientY);
  }

  function overscrollAlbumPanelPointer(event: PointerEvent<HTMLElement>) {
    overscrollAlbumPanel(event.clientY);
  }

  function finishAlbumPanelPointerDrag(event: PointerEvent<HTMLElement>) {
    finishAlbumPanelDrag(event.clientY);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }

  function getTouchClientY(event: TouchEvent) {
    return event.changedTouches[0]?.clientY ?? event.touches[0]?.clientY ?? null;
  }

  function startAlbumPanelTouchDrag(event: TouchEvent) {
    if (isAlbumPanelInteractiveTarget(event.target)) return;

    const pointerY = getTouchClientY(event);
    if (pointerY !== null) startAlbumPanelDrag(pointerY);
  }

  function overscrollAlbumPanelTouch(event: TouchEvent) {
    const pointerY = getTouchClientY(event);
    if (pointerY === null) return;

    const dragStart = albumPanelDragStartRef.current;
    const dragDistance = dragStart ? pointerY - dragStart.pointerY : 0;
    if (
      dragStart &&
      (dragStart.isCollapsed || (!dragStart.isCollapsed && dragStart.scrollTop <= 0 && dragDistance > albumPanelDragTolerance))
    ) {
      event.preventDefault();
    }

    overscrollAlbumPanel(pointerY);
  }

  function finishAlbumPanelTouchDrag(event: TouchEvent) {
    const pointerY = getTouchClientY(event);
    if (pointerY !== null) {
      finishAlbumPanelDrag(pointerY);
    } else {
      albumPanelDragStartRef.current = null;
    }
  }

  function startAlbumTagEditing() {
    if (!selectedAlbum) return;
    setAlbumTagDraft(makeAlbumTagDraft(selectedAlbum));
    setAlbumTagMessage(null);
    setIsAlbumTagEditing(true);
  }

  function cancelAlbumTagEditing() {
    setAlbumTagDraft(makeAlbumTagDraft(selectedAlbum));
    setAlbumTagMessage(null);
    setIsAlbumTagEditing(false);
  }

  async function saveAlbumTags() {
    if (!selectedAlbum || !hasAlbumTagChanges || isSavingAlbumTags) return;
    if (!albumTagDraft.album.trim()) {
      setAlbumTagMessage({ key: "tags.albumRequired" });
      return;
    }

    try {
      setIsSavingAlbumTags(true);
      if (!hasRealBackend) {
        setAlbums((currentAlbums) =>
          currentAlbums.map((album) =>
            album.id === selectedAlbum.id
              ? {
                  ...album,
                  title: albumTagDraft.album.trim(),
                  artist: albumTagDraft.albumArtist.trim() || album.artist,
                  year: parseOptionalYear(albumTagDraft.year),
                  genre: albumTagDraft.genre.trim() || null,
                  tracks: album.tracks.map((track) => ({
                    ...track,
                    artist: albumTagDraft.artist.trim() || track.artist,
                  })),
                }
              : album,
          ),
        );
        setAlbumTagMessage({ key: "tags.mockSaved" });
      } else {
        const result = await updateAlbumTags(selectedAlbum.id, albumTagDraft);
        const snapshot = await loadLibrarySnapshot();
        applyLibrarySnapshot(snapshot, { resetPlayback: false });
        notifyLibraryChanged();
        setSelectedAlbumId(result.albumId);
        setAlbumTagMessage(
          result.failedFiles.length > 0
            ? { key: "tags.partialSaved", values: { updated: result.updatedFiles, failed: result.failedFiles.length } }
            : { key: "tags.saved", values: { updated: result.updatedFiles } },
        );
      }
      setIsAlbumTagEditing(false);
    } catch (error) {
      setAlbumTagMessage(toI18nError(error));
    } finally {
      setIsSavingAlbumTags(false);
    }
  }

  async function saveTrackTags() {
    if (!detailTrack || !detailAlbum || !hasTrackTagChanges || isSavingTrackTags) return;
    if (!trackTagDraft.title.trim()) {
      setTrackTagMessage({ key: "tags.trackTitleRequired" });
      return;
    }
    if (!trackTagDraft.album.trim()) {
      setTrackTagMessage({ key: "tags.albumRequired" });
      return;
    }

    try {
      setIsSavingTrackTags(true);
      if (!hasRealBackend) {
        setAlbums((currentAlbums) =>
          currentAlbums.map((album) => ({
            ...album,
            title: album.id === detailAlbum.id ? trackTagDraft.album.trim() : album.title,
            year: album.id === detailAlbum.id ? parseOptionalYear(trackTagDraft.year) : album.year,
            genre: album.id === detailAlbum.id ? trackTagDraft.genre.trim() || null : album.genre,
            tracks: album.tracks.map((track) =>
              track.id === detailTrack.id
                ? {
                    ...track,
                    title: trackTagDraft.title.trim(),
                    artist: trackTagDraft.artist.trim() || track.artist,
                    trackNumber: parseOptionalYear(trackTagDraft.trackNumber),
                    discNumber: parseOptionalYear(trackTagDraft.discNumber),
                  }
                : track,
            ),
          })),
        );
        setTrackTagMessage({ key: "tags.mockSaved" });
      } else {
        const result = await updateTrackTags(detailTrack.id, trackTagDraft);
        const snapshot = await loadLibrarySnapshot();
        applyLibrarySnapshot(snapshot, { resetPlayback: false });
        notifyLibraryChanged();
        setSelectedAlbumId(result.albumId);
        setDetailTrackId(result.trackId);
        setTrackTagMessage({ key: "tags.trackSaved" });
      }
      setEditingTrackTag(null);
    } catch (error) {
      setTrackTagMessage(toI18nError(error));
    } finally {
      setIsSavingTrackTags(false);
    }
  }

  async function saveTrackUserState(nextIsFavorite: boolean, nextRating: number | null) {
    if (!detailTrack || isSavingTrackUserState) return;

    try {
      setIsSavingTrackUserState(true);
      setTrackTagMessage(null);

      if (!hasRealBackend) {
        applyTrackUserState(detailTrack.id, nextIsFavorite, nextRating);
        setTrackTagMessage({ key: "trackDetail.userStateSaved" });
        return;
      }

      const result = await updateTrackUserState(detailTrack.id, nextIsFavorite, nextRating);
      applyTrackUserState(result.trackId, result.isFavorite, result.rating);
      notifyLibraryChanged();
      setTrackTagMessage({ key: "trackDetail.userStateSaved" });
    } catch (error) {
      setTrackTagMessage(toI18nError(error));
    } finally {
      setIsSavingTrackUserState(false);
    }
  }

  async function chooseArtwork() {
    setTrackTagMessage(null);

    if (!isTauriRuntime) {
      setTrackTagMessage({ key: "trackDetail.artworkDesktopOnly" });
      return;
    }

    try {
      const selectedPath = await openDialog({
        filters: [
          {
            name: "Images",
            extensions: ["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff"],
          },
        ],
        multiple: false,
      });

      if (typeof selectedPath === "string") {
        setArtworkDraftPath(selectedPath);
        setArtworkPreviewSrc(getBackendMediaSrc(selectedPath));
      }
    } catch (error) {
      setTrackTagMessage(toI18nError(error));
    }
  }

  function openArtworkCandidateDialog() {
    if (!detailAlbum || !detailTrack || !isTauriRuntime || !hasRealBackend) {
      setTrackTagMessage({ key: "trackDetail.artworkDesktopOnly" });
      return;
    }

    setArtworkSearchQuery(buildArtworkSearchQuery(detailAlbum.title, detailAlbum.artist, detailTrack.artist));
    setArtworkCandidateMessage(null);
    setArtworkCandidates([]);
    setSelectedArtworkCandidateId(null);
    setSelectedArtworkRelease(null);
    setArtworkSearchProgress({ messageKey: "artworkSearch.progressOpeningDialog", completed: 4, total: 100 });
    setArtworkCandidatePreviewSrc(artworkPreviewSrc);
    setIsArtworkCandidateDialogOpen(true);
    const requestId = ++artworkSearchRequestIdRef.current;
    void (async () => {
      await waitForNextPaint();
      if (requestId !== artworkSearchRequestIdRef.current) return;
      setArtworkSearchProgress({ messageKey: "artworkSearch.progressPreparing", completed: 8, total: 100 });
      await searchAlbumArtworkCandidatesFor(detailAlbum.title, detailAlbum.artist, detailAlbum, requestId);
    })();
  }

  function closeArtworkCandidateDialog() {
    artworkSearchRequestIdRef.current += 1;
    setIsSearchingArtworkCandidates(false);
    setArtworkSearchProgress(null);
    setIsArtworkCandidateDialogOpen(false);
  }

  async function openArtworkGoogleSearch() {
    if (!isTauriRuntime) {
      setArtworkCandidateMessage({ key: "trackDetail.artworkDesktopOnly" });
      return;
    }

    const query = artworkSearchQuery.trim() || (detailAlbum ? buildArtworkSearchQuery(detailAlbum.title, detailAlbum.artist, detailTrack?.artist) : "");
    if (!query) {
      setArtworkCandidateMessage({ key: "artworkSearch.empty" });
      return;
    }

    try {
      await openUrl(buildGoogleImagesUrl(query));
    } catch (error) {
      setArtworkCandidateMessage(toI18nError(error));
    }
  }

  async function searchAlbumArtworkCandidates() {
    if (!detailAlbum) return;

    const query = artworkSearchQuery.trim() || buildArtworkSearchQuery(detailAlbum.title, detailAlbum.artist, detailTrack?.artist);
    if (!query) {
      setArtworkCandidateMessage({ key: "artworkSearch.empty" });
      return;
    }

    const requestId = ++artworkSearchRequestIdRef.current;
    setArtworkCandidates([]);
    setSelectedArtworkCandidateId(null);
    setSelectedArtworkRelease(null);
    setArtworkCandidatePreviewSrc("");
    setArtworkSearchProgress({ messageKey: "artworkSearch.progressPreparing", completed: 8, total: 100 });
    await searchAlbumArtworkCandidatesFor(query, detailAlbum.artist, detailAlbum, requestId);
  }

  async function searchAlbumArtworkCandidatesFor(
    albumTitle: string,
    albumArtist: string,
    album: Album,
    requestId = ++artworkSearchRequestIdRef.current,
  ) {
    try {
      setIsSearchingArtworkCandidates(true);
      setArtworkSearchProgress((progress) => ({
        messageKey: "artworkSearch.progressPreparing",
        completed: Math.max(progress?.completed ?? 0, 10),
        total: 100,
      }));
      setArtworkCandidateMessage(null);
      const firstTrack = firstSearchableTrack(album);
      await waitForNextPaint();
      if (requestId !== artworkSearchRequestIdRef.current) return;
      const result = await searchArtworkCandidates(albumTitle, albumArtist, firstTrack?.title, firstTrack?.artist, 8, requestId);
      if (requestId !== artworkSearchRequestIdRef.current) return;
      setArtworkSearchProgress((progress) => ({
        messageKey: "artworkSearch.progressLoadingCandidateList",
        completed: Math.max(progress?.completed ?? 0, 86),
        total: 100,
      }));
      setArtworkCandidates(
        result.candidates.map((candidate) => hydrateArtworkCandidatePreview(candidate)),
      );
      setSelectedArtworkCandidateId(null);
      setSelectedArtworkRelease(null);
      setArtworkCandidatePreviewSrc("");
      if (result.candidates.length === 0) {
        setArtworkCandidateMessage({ key: "artworkSearch.noCandidates" });
        setArtworkSearchProgress({ messageKey: "artworkSearch.progressComplete", completed: 100, total: 100 });
        window.setTimeout(() => {
          if (requestId === artworkSearchRequestIdRef.current) setArtworkSearchProgress(null);
        }, 900);
        return;
      }
      window.requestAnimationFrame(() => {
        if (requestId === artworkSearchRequestIdRef.current) {
          setArtworkSearchProgress((progress) => ({
            messageKey: "artworkSearch.progressRenderingCandidates",
            completed: Math.max(progress?.completed ?? 0, 92),
            total: 100,
          }));
        }
      });
      void scoreArtworkCandidatesFor(result.candidates, album, requestId);
    } catch (error) {
      if (requestId !== artworkSearchRequestIdRef.current) return;
      setArtworkCandidateMessage(toI18nError(error));
      setArtworkSearchProgress(null);
    } finally {
      if (requestId === artworkSearchRequestIdRef.current) {
        setIsSearchingArtworkCandidates(false);
      }
    }
  }

  async function scoreArtworkCandidatesFor(candidates: ArtworkCandidate[], album: Album, requestId: number) {
    for (const candidate of candidates) {
      if (requestId !== artworkSearchRequestIdRef.current) return;
      const releaseId = candidate.releaseId ?? candidate.id;
      if (!releaseId) continue;
      try {
        const release = await inspectArtworkReleaseCached(releaseId);
        if (requestId !== artworkSearchRequestIdRef.current) return;
        const matchScore = computeArtworkReleaseMatchScore(album, release);
        setArtworkCandidates((currentCandidates) =>
          sortArtworkCandidatesByMatchScore(
            currentCandidates.map((currentCandidate) =>
              currentCandidate.id === candidate.id ? { ...currentCandidate, matchScore } : currentCandidate,
            ),
          ),
        );
      } catch {
        if (requestId !== artworkSearchRequestIdRef.current) return;
        setArtworkCandidates((currentCandidates) =>
          currentCandidates.map((currentCandidate) =>
            currentCandidate.id === candidate.id ? { ...currentCandidate, matchScore: null } : currentCandidate,
          ),
        );
      }
      if (requestId !== artworkSearchRequestIdRef.current) return;
      const scoredCandidates = Math.min(
        candidates.length,
        Math.max(0, candidates.findIndex((currentCandidate) => currentCandidate.id === candidate.id) + 1),
      );
      setArtworkSearchProgress((progress) => {
        const scoringRatio = candidates.length > 0 ? scoredCandidates / candidates.length : 1;
        return {
          messageKey: "artworkSearch.progressScoringCandidates",
          completed: Math.max(progress?.completed ?? 0, Math.min(99, 92 + Math.round(scoringRatio * 7))),
          total: 100,
        };
      });
      await delay(350);
    }
    if (requestId === artworkSearchRequestIdRef.current) {
      setArtworkSearchProgress((progress) =>
        progress
          ? {
              messageKey: "artworkSearch.progressComplete",
              completed: 100,
              total: 100,
            }
          : null,
      );
      window.setTimeout(() => {
        if (requestId === artworkSearchRequestIdRef.current) setArtworkSearchProgress(null);
      }, 900);
    }
  }

  function sortArtworkCandidatesByMatchScore(candidates: ArtworkCandidate[]) {
    return [...candidates].sort((left, right) => {
      const leftScore = left.matchScore ?? -1;
      const rightScore = right.matchScore ?? -1;
      if (leftScore !== rightScore) return rightScore - leftScore;
      return String(left.title).localeCompare(String(right.title));
    });
  }

  async function chooseArtworkCandidate(candidate: ArtworkCandidate) {
    const releaseId = candidate.releaseId ?? candidate.id;
    if (!releaseId || isInspectingArtworkRelease) return;
    const cachedPreviewPath = readCachedArtworkPreviewPath(releaseId);
    const candidatePreview = getArtworkCandidateSelectionPreview(candidate, cachedPreviewPath, getBackendMediaSrc);

    try {
      setIsInspectingArtworkRelease(true);
      setArtworkCandidateMessage(null);
      setSelectedArtworkCandidateId(candidate.id);
      setSelectedArtworkRelease(null);
      setArtworkDraftPath(candidatePreview.rawPath);
      setArtworkCandidatePreviewSrc(candidatePreview.previewSrc);
      if (candidatePreview.candidatePatch) {
        setArtworkCandidates((currentCandidates) =>
          currentCandidates.map((currentCandidate) =>
            currentCandidate.id === candidate.id
              ? { ...currentCandidate, ...candidatePreview.candidatePatch }
              : currentCandidate,
          ),
        );
      }
      const release = await inspectArtworkReleaseCached(releaseId);
      setSelectedArtworkRelease(release);
    } catch (error) {
      setArtworkCandidateMessage(toI18nError(error));
    } finally {
      setIsInspectingArtworkRelease(false);
    }
  }

  async function inspectArtworkReleaseCached(releaseId: string) {
    const cachedRelease = readCachedArtworkRelease(releaseId);
    if (cachedRelease) return cachedRelease;
    const release = await inspectArtworkRelease(releaseId);
    writeCachedArtworkRelease(release);
    return release;
  }

  function delay(milliseconds: number) {
    return new Promise<void>((resolve) => {
      window.setTimeout(resolve, milliseconds);
    });
  }

  async function previewSelectedArtworkCandidate() {
    const candidate = artworkCandidates.find((currentCandidate) => currentCandidate.id === selectedArtworkCandidateId);
    const releaseId = candidate?.releaseId ?? candidate?.id ?? null;
    if (!candidate || (!candidate.imageUrl && !releaseId) || isPreviewingArtworkCandidate) return;

    try {
      setIsPreviewingArtworkCandidate(true);
      setArtworkCandidateMessage(null);
      const result = await previewArtworkCandidate(candidate.imageUrl ?? null, releaseId);
      const previewSrc = getBackendMediaSrc(result.previewPath);
      if (releaseId) {
        writeCachedArtworkPreviewPath(releaseId, result.previewPath);
      }
      setArtworkDraftPath(result.previewPath);
      setArtworkPreviewSrc(previewSrc);
      setArtworkCandidatePreviewSrc(previewSrc);
      setArtworkCandidates((currentCandidates) =>
        currentCandidates.map((currentCandidate) =>
          currentCandidate.id === candidate.id
            ? { ...currentCandidate, previewPath: previewSrc, previewRawPath: result.previewPath }
            : currentCandidate,
        ),
      );
    } catch (error) {
      setArtworkCandidateMessage(toI18nError(error));
    } finally {
      setIsPreviewingArtworkCandidate(false);
    }
  }

  function hydrateArtworkCandidatePreview(candidate: ArtworkCandidate): ArtworkCandidate {
    const releaseId = candidate.releaseId ?? candidate.id;
    const cachedPreviewPath = releaseId ? readCachedArtworkPreviewPath(releaseId) : null;
    return hydrateArtworkCandidatePreviewState(candidate, { cachedPreviewPath, toMediaSrc: getBackendMediaSrc });
  }

  function firstSearchableTrack(album: Album) {
    return [...album.tracks]
      .sort((left, right) => {
        const leftDisc = left.discNumber ?? 1;
        const rightDisc = right.discNumber ?? 1;
        if (leftDisc !== rightDisc) return leftDisc - rightDisc;
        return (left.trackNumber ?? Number.MAX_SAFE_INTEGER) - (right.trackNumber ?? Number.MAX_SAFE_INTEGER);
      })
      .find((track) => isSearchableTrackTitle(track.title));
  }

  function isSearchableTrackTitle(title: string) {
    const normalized = title
      .normalize("NFKC")
      .toLocaleLowerCase()
      .replace(/[\p{P}\p{S}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
    return (
      normalized.length >= 2 &&
      !/^\d+$/.test(normalized) &&
      !/^(?:untitled|untitle|unknown|unknown track|no title|audio track|track|trk|名称未設定|無題|不明な曲)(?:\s*\d+)?$/i.test(normalized)
    );
  }

  async function choosePlaylistArtwork(playlist: Playlist) {
    if (isSavingPlaylistArtwork) return;

    if (!isTauriRuntime) {
      setLibraryInfo({ key: "trackDetail.artworkDesktopOnly" });
      return;
    }

    try {
      const selectedPath = await openDialog({
        filters: [
          {
            name: "Images",
            extensions: ["jpg", "jpeg", "png", "gif", "bmp", "tif", "tiff"],
          },
        ],
        multiple: false,
      });

      if (typeof selectedPath !== "string") return;

      setIsSavingPlaylistArtwork(true);
      setLibraryInfo(null);

      if (!hasRealBackend) {
        setPlaylists((currentPlaylists) =>
          currentPlaylists.map((currentPlaylist) =>
            currentPlaylist.id === playlist.id
              ? { ...currentPlaylist, artworkPath: selectedPath }
              : currentPlaylist,
          ),
        );
        setLibraryInfo({ key: "tags.artworkSaved" });
        return;
      }

      const result = await updatePlaylistArtwork(playlist.id, selectedPath);
      const snapshot = await loadLibrarySnapshot();
      applyPlaylistSnapshot(snapshot);
      setSelectedPlaylistId(result.playlistId);
      notifyLibraryChanged();
      setLibraryInfo({ key: "tags.artworkSaved" });
    } catch (error) {
      setLibraryInfo(toI18nError(error));
    } finally {
      setIsSavingPlaylistArtwork(false);
    }
  }

  async function saveTrackArtwork() {
    if (!detailTrack || !detailAlbum || isSavingArtwork) return;

    if (!artworkDraftPath.trim()) {
      setTrackTagMessage({ key: "trackDetail.artworkRequired" });
      return;
    }

    try {
      setIsSavingArtwork(true);
      setTrackTagMessage(null);

      const result = await updateAlbumArtwork(detailAlbum.id, artworkDraftPath);
      const snapshot = await loadLibrarySnapshot();
      applyLibrarySnapshot(snapshot, { resetPlayback: false });
      notifyLibraryChanged();
      setSelectedAlbumId(result.albumId);
      setArtworkDraftPath("");
      setArtworkPreviewSrc("");
      setArtworkCandidatePreviewSrc("");
      setSelectedArtworkRelease(null);
      setTrackTagMessage(
        result.failedFiles.length > 0
          ? { key: "tags.partialSaved", values: { updated: result.updatedFiles, failed: result.failedFiles.length } }
          : { key: "tags.artworkSaved" },
      );
      setArtworkCandidateMessage({ key: "tags.artworkSaved" });
      setIsArtworkCandidateDialogOpen(false);
    } catch (error) {
      setTrackTagMessage(toI18nError(error));
    } finally {
      setIsSavingArtwork(false);
    }
  }

  const handleRemoteCommand = useEffectEvent((command: QueuedRemotePlayerCommand) => {
    dispatchRemotePlayerCommand(command, {
      albums,
      changeShuffle,
      currentTrackId: currentTrack?.id ?? null,
      enqueueTrackIds,
      findAlbumByTrackId,
      findTrackById,
      findTracksByIds,
      isShuffle,
      pausePlayback,
      playNextTrack,
      playPlayback,
      playPreviousTrack,
      refreshLibrary,
      refreshPlaylist,
      repeatMode,
      replacePlaybackQueue,
      resetPlayerPosition: () => playerBarRef.current?.resetPosition(),
      seekTo,
      selectAlbum,
      selectTrack,
      setCurrentTrack,
      restartListeningEpisode: () => setListeningEpisodeVersion((version) => version + 1),
      setIsPlaying,
      setPlaybackAlbumId,
      setPlaybackPlaylistId,
      setPlaybackQueueTrackIds,
      setIsShuffle,
      setRepeatMode,
      setSelectedAlbumId,
      setVolume,
      stepVolume,
      toggleMute,
      togglePlayback,
    });
  });

  const publishCurrentRemotePlayerState = useEffectEvent(() => {
    const state: RemotePlayerState = {
      currentTime: playerBarRef.current?.getCurrentTime() ?? 0,
      currentTrackId: currentTrack?.id ?? null,
      isPlaying,
      isShuffle,
      playbackAlbumId,
      playbackPlaylistId,
      queueTrackIds: queue.map((track) => track.id),
      queueIndex: currentTrackIndex,
      repeatMode,
      selectedAlbumId,
      volume: playerBarRef.current?.getVolume() ?? 0.85,
    };
    void publishRemotePlayerState(state).catch(() => {
      // State publication is best-effort; playback should not be interrupted.
    });
  });

  const syncRemotePlayerState = useEffectEvent(() => {
    const requestId = remoteSyncRequestIdRef.current + 1;
    remoteSyncRequestIdRef.current = requestId;
    void getRemotePlayerState()
      .then(({ clientReceivedAtMs, clientRequestedAtMs, responseSentAtMs, state, stateCapturedAtMs }) => {
        if (requestId !== remoteSyncRequestIdRef.current) return;
        if (state) {
          applyRemotePlayerState(state, {
            clientReceivedAtMs,
            clientRequestedAtMs,
            responseSentAtMs,
            stateCapturedAtMs,
          });
        }
      })
      .catch((error: unknown) => {
        if (requestId === remoteSyncRequestIdRef.current) setPlaybackError(String(error));
      });
  });

  useEffect(() => {
    if (!isTauriRuntime) return;

    publishCurrentRemotePlayerState();
    const timer = window.setInterval(() => publishCurrentRemotePlayerState(), remotePlayerStateSyncIntervalMs);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isTauriRuntime) return;

    const pollCommands = () => {
      void getRemotePlayerCommands(lastRemoteCommandIdRef.current)
        .then(({ commands, hasGap, latestId }) => {
          if (hasGap) {
            lastRemoteCommandIdRef.current = latestId;
            void getRemotePlayerState()
              .then(({ clientReceivedAtMs, clientRequestedAtMs, responseSentAtMs, state, stateCapturedAtMs }) => {
                if (state) {
                  applyRemotePlayerState(state, {
                    clientReceivedAtMs,
                    clientRequestedAtMs,
                    responseSentAtMs,
                    stateCapturedAtMs,
                  });
                }
              })
              .catch((error: unknown) => setPlaybackError(String(error)));
            void refreshLibrary();
            return;
          }
          for (const command of commands) {
            lastRemoteCommandIdRef.current = Math.max(lastRemoteCommandIdRef.current, command.id);
            handleRemoteCommand(command);
          }
        })
        .catch((error: unknown) => setPlaybackError(String(error)));
    };

    pollCommands();
    const timer = window.setInterval(pollCommands, playerCommandPollIntervalMs);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isBrowserBackendRuntime) return;

    syncRemotePlayerState();
    const timer = window.setInterval(() => syncRemotePlayerState(), remotePlayerStateSyncIntervalMs);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!isBrowserBackendRuntime && !isTauriRuntime) return;
    if (!currentTrack || !isPlaying) {
      resetAudioAnalysisLoad();
      return;
    }

    loadTrackAnalysis(currentTrack);
  }, [currentTrack?.id, isPlaying]);

  useEffect(() => {
    if (!isMockDataRuntime || !isPlaying || !currentTrack) {
      if (isMockDataRuntime) clearAudioAnalysisPacket();
      return;
    }

    const duration = currentTrack.durationSeconds && currentTrack.durationSeconds > 0
      ? currentTrack.durationSeconds
      : 15 * 60;
    const segment = getMockAudioAnalysisSegment(currentTrack.id, 0, duration);
    const nextPacket = makeAudioAnalysisPacketFromSegment(
      segment,
      playerBarRef.current?.getCurrentTime() ?? 0,
      audioAnalysisSampleIntervalMs,
      performance.now(),
    );
    audioAnalysisPacketRef.current = nextPacket;
  }, [currentTrack?.id, isPlaying]);

  useEffect(() => {
    if (!isBrowserBackendRuntime) return;

    const pollLibraryCommands = () => {
      void getRemotePlayerCommands(lastLibraryCommandIdRef.current)
        .then(({ commands, hasGap, latestId }) => {
          if (hasGap) {
            lastLibraryCommandIdRef.current = latestId;
            void refreshLibrary();
            return;
          }
          for (const command of commands) {
            lastLibraryCommandIdRef.current = Math.max(lastLibraryCommandIdRef.current, command.id);
            if (command.commandType === "refresh-library") {
              void refreshLibrary();
            } else if (command.commandType === "refresh-playlist") {
              const playlistId = getCommandEntityId(command, "playlistId");
              if (playlistId !== null) void refreshPlaylist(playlistId);
            }
          }
        })
        .catch((error: unknown) => setPlaybackError(String(error)));
    };

    pollLibraryCommands();
    const timer = window.setInterval(pollLibraryCommands, libraryCommandPollIntervalMs);
    return () => window.clearInterval(timer);
  }, []);

  const mediaKeyHandlers = useMemo(
    () => ({
      onPlayPlayback: playPlayback,
      onPausePlayback: pausePlayback,
      onTogglePlayback: togglePlayback,
      onPreviousTrack: playPreviousTrack,
      onNextTrack: () => playNextTrack(),
      onSeekPlayback: seekTo,
      onVolumeStep: stepVolume,
      onToggleMute: toggleMute,
      onToggleShuffle: toggleShuffle,
      onCycleRepeat: cycleRepeatMode,
      onToggleSidebar: () => setIsSidebarCollapsed((value) => !value),
      onJumpToAlbumLetter: jumpToAlbumLetter,
    }),
    [currentTrack, currentTrackIndex, filteredAlbums, isPlaying, isShuffle, playbackAlbum?.id, queue, repeatMode, selectedAlbum, selectedAlbumId, t],
  );

  useGlobalMediaKeys(mediaKeyHandlers);

  const libraryWorkerInfo: I18nMessage = isScanning
    ? { key: "status.workerLibraryScan" }
    : { key: "status.workerIdle" };
  const shouldShowLibraryStatus =
    libraryInfo !== null &&
    hasRealBackend &&
    (libraryInfo.key !== "status.loadedAlbums" || libraryWorkerInfo.key !== "status.workerIdle");

  return {
    albums,
    analysisLibraryPath,
    libraryRevision,
    refreshLibrary,
    albumListMode,
    albumPanelDragStartRef,
    albumPanelRef,
    albumSortDirection,
    albumSortMode,
    albumTagDraft,
    albumTagMessage,
    albumViewMode,
    albumsPanelRef,
    addTracksToSelectedPlaylist,
    addTrackToSelectedPlaylist,
    applyRemotePlayerState,
    artworkCandidateMessage,
    artworkCandidatePreviewSrc,
    artworkCandidates,
    artworkSearchProgress,
    artworkDraftPath,
    artworkPreviewSrc,
    artworkSearchQuery,
    audioAnalysisPacketRef,
    audioRef,
    primaryAudioRef,
    secondaryAudioRef,
    availableAppUpdate,
    cancelAlbumTagEditing,
    changeLibrarySidebarSectionOpen,
    changeMcpEnabled,
    changePlaying,
    changeShuffle,
    changeTrackDetailTab,
    chooseArtwork,
    chooseArtworkCandidate,
    choosePlaylistArtwork,
    closeArtworkCandidateDialog,
    closeTrackDetail,
    currentLyrics,
    currentTrack,
    cycleRepeatMode,
    deleteSelectedPlaylist,
    saveTrackIdsAsPlaylist,
    detailAlbum,
    detailArtworkSrc,
    detailLyrics,
    detailTrack,
    displayedLibraryPath,
    editingTrackTag,
    filteredAlbums,
    finishAlbumPanelPointerDrag,
    finishAlbumPanelTouchDrag,
    finishTrackLongPress,
    handleCheckForUpdate,
    handleInstallAvailableUpdate,
    hasCheckedForUpdate,
    handleChooseFolder,
    handleScan,
    handleTrackEnded,
    hasAlbumTagChanges,
    hasRealBackend,
    hasTrackTagChanges,
    isAlbumPanelCollapsed,
    isAlbumTagEditing,
    isArtworkCandidateDialogOpen,
    isBrowserBackendRuntime,
    isCheckingForUpdate,
    isLibraryMenuOpen,
    isLibrarySettingsOpen,
    isMcpEnabled,
    isMockDataRuntime,
    isPlaying,
    isInspectingArtworkRelease,
    isSavingAlbumTags,
    isSavingArtwork,
    isSavingPlaylistArtwork,
    isSavingTrackTags,
    isSavingTrackUserState,
    isScanning,
    isPreviewingArtworkCandidate,
    isSearchingArtworkCandidates,
    isShuffle,
    isSidebarCollapsed,
    isTauriRuntime,
    libraryInfo,
    libraryPath,
    librarySidebarSectionState,
    libraryWorkerInfo,
    locale,
    lyricsOnly,
    mcpError,
    mcpUrl,
    moveTrackLongPress,
    openSelectedAlbumArtworkEditor,
    openAlbumFromPlaylist,
    openArtworkCandidateDialog,
    openArtworkGoogleSearch,
    openPlaylistAddTracks,
    openTrackDetail,
    openTrackLyrics,
    overscrollAlbumPanelPointer,
    overscrollAlbumPanelTouch,
    pausePlayback,
    enqueueTrackIds,
    playAlbum,
    playNextTrack,
    playPlayback,
    playPlaylist,
    playPlaylistTrack,
    playPreviousTrack,
    playQueuedTrack,
    playTrack,
    playTrackIds,
    previewSelectedArtworkCandidate,
    playbackAlbum,
    playbackError,
    playbackGain,
    getScheduledPosition,
    getScheduledDuration,
    isScheduledPlayback,
    seekScheduledPlayback,
    changeScheduledVolume,
    playbackOptions,
    playbackSource,
    playerBarRef,
    playlistSortDirection,
    playlistSortMode,
    playlists,
    query,
    queue,
    currentTrackIndex,
    moveQueuedTrack,
    removeQueuedTrack,
    changeSleepTimer,
    sleepTimer,
    initialPlaybackVolume: savedPlaybackSession?.volume,
    remoteAccess,
    remotePlaybackClockRef,
    reloadSelectedPlaylist,
    removeTrackFromSelectedPlaylist,
    renameSelectedPlaylist,
    repeatMode,
    reorderTrackInSelectedPlaylist,
    saveAlbumTags,
    saveTrackArtwork,
    saveTrackTags,
    saveTrackUserState,
    scrollAlbumPanel,
    seekTo,
    selectAlbum,
    selectedAlbum,
    selectedArtworkCandidateId,
    selectedArtworkRelease,
    selectedAlbumTrackEntries,
    selectedPlaylist,
    selectedPlaylistId,
    selectedPlaylistTrackEntries,
    selectedTrackId,
    selectTrack,
    selectPlaylist,
    createEmptyPlaylist,
    setAlbumListMode,
    setAlbumSortDirection,
    setAlbumSortMode,
    setAlbumTagDraft,
    setAlbumViewMode,
    setArtworkDraftPath,
    setIsLibraryMenuOpen,
    setIsLibrarySettingsOpen,
    setIsSidebarCollapsed,
    setLocale,
    setLyricsOnly,
    handlePlaybackFailure,
    setPlaybackOptions,
    setPlaybackError,
    setPlaylistSortDirection,
    setPlaylistSortMode,
    setQuery,
    setThemeName,
    setTrackTagDraft,
    setEditingTrackTag,
    setLibraryPath,
    setArtworkSearchQuery,
    setVolume,
    shouldShowLibraryStatus,
    startAlbumPanelPointerDrag,
    startAlbumPanelTouchDrag,
    startAlbumTagEditing,
    startTrackLongPress,
    t,
    themeName,
    togglePlayback,
    trackDetailTab,
    trackTagDraft,
    trackTagMessage,
    updateInfo,
    searchAlbumArtworkCandidates,
  };
}

function nextArtworkSearchProgressValue(status: string, currentValue: number) {
  const nextValue = (() => {
    if (status === "preparing") return Math.max(currentValue + 3, 14);
    if (status === "release-search") return Math.max(currentValue + 4, 22);
    if (status === "release-group-search") return Math.max(currentValue + 4, 52);
    if (status === "recording-search") return Math.max(currentValue + 3, 66);
    if (status.includes("fallback")) return Math.max(currentValue + 2, 76);
    if (status === "thumbnail-search") return Math.max(currentValue + 2, 78);
    if (status === "completed") return Math.max(currentValue + 2, 84);
    return currentValue + 2;
  })();

  if (status === "release-search") return Math.min(nextValue, 50);
  if (status === "release-group-search") return Math.min(nextValue, 64);
  if (status === "recording-search") return Math.min(nextValue, 74);
  if (status.includes("fallback")) return Math.min(nextValue, 84);
  if (status === "thumbnail-search") return Math.min(nextValue, 86);
  return Math.min(nextValue, 88);
}

export type AppController = ReturnType<typeof useAppController>;
