import { type ComponentProps, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AlbumBrowser } from "../components/AlbumBrowser";
import { ArtworkCandidateDialog } from "../components/ArtworkCandidateDialog";
import { LibrarySettingsDialog } from "../components/LibrarySettingsDialog";
import { Discovery } from "../features/discovery/Discovery";
import { LibraryTools } from "../features/library/presentation/LibraryTools";
import { LibrarySidebar } from "../components/LibrarySidebar";
import { PlayerBar } from "../components/PlayerBar";
import { PlayerVisualizerLoadingOverlay } from "../components/PlayerVisualizerLoadingOverlay";
import { SelectedAlbumPanel } from "../components/SelectedAlbumPanel";
import { SelectedPlaylistPanel } from "../components/SelectedPlaylistPanel";
import { PlaylistRecovery } from "../features/library/presentation/PlaylistRecovery";
import { TrackDetailDialog } from "../components/TrackDetailDialog";
import { useLibraryController } from "../features/library/presentation/useLibraryController";
import { usePlaybackController } from "../features/playback/presentation/usePlaybackController";
import { useMiniPlayer } from "../features/playback/presentation/useMiniPlayer";
import { useRemoteAudioAnalysis } from "../features/remote-player/presentation/useRemoteAudioAnalysis";
import { useRemotePlayerSync } from "../features/remote-player/presentation/useRemotePlayerSync";
import { useTagEditingController } from "../features/tag-editing/presentation/useTagEditingController";
import { useAlbumPanelGesture } from "../features/ui-interactions/presentation/useAlbumPanelGesture";
import { useTrackLongPress } from "../features/ui-interactions/presentation/useTrackLongPress";
import type { AppController } from "./hooks/useAppController";

type PlayerVisualizerOverlayModule = typeof import("../components/PlayerVisualizerOverlay");
type PlayerBarBaseProps = Omit<ComponentProps<typeof PlayerBar>, "onOpenVisualizer">;
type PlayerVisualizerOverlayProps = Omit<ComponentProps<PlayerVisualizerOverlayModule["PlayerVisualizerOverlay"]>, "onClose">;

let playerVisualizerOverlayModulePromise: Promise<PlayerVisualizerOverlayModule> | null = null;
let loadedPlayerVisualizerOverlayModule: PlayerVisualizerOverlayModule | null = null;

function preloadPlayerVisualizerOverlay() {
  if (loadedPlayerVisualizerOverlayModule) {
    return Promise.resolve(loadedPlayerVisualizerOverlayModule);
  }
  playerVisualizerOverlayModulePromise ??= import("../components/PlayerVisualizerOverlay")
    .then((module) => {
      loadedPlayerVisualizerOverlayModule = module;
      return module;
    })
    .catch((error) => {
      playerVisualizerOverlayModulePromise = null;
      throw error;
    });
  return playerVisualizerOverlayModulePromise;
}

type PlayerExperienceProps = {
  playerBarProps: PlayerBarBaseProps;
  visualizerProps: PlayerVisualizerOverlayProps;
};

function PlayerExperience({
  playerBarProps,
  visualizerProps,
}: PlayerExperienceProps) {
  const [isPlayerVisualizerOpen, setIsPlayerVisualizerOpen] = useState(false);
  const [shouldMountVisualizer, setShouldMountVisualizer] = useState(false);
  const [playerVisualizerModule, setPlayerVisualizerModule] = useState<PlayerVisualizerOverlayModule | null>(
    () => loadedPlayerVisualizerOverlayModule,
  );
  const deferredMountRef = useRef<(() => void) | null>(null);
  const LoadedPlayerVisualizerOverlay = playerVisualizerModule?.PlayerVisualizerOverlay;

  function cancelDeferredVisualizerMount() {
    deferredMountRef.current?.();
    deferredMountRef.current = null;
  }

  function preparePlayerVisualizerView() {
    if (loadedPlayerVisualizerOverlayModule) {
      setPlayerVisualizerModule(loadedPlayerVisualizerOverlayModule);
      return;
    }
    void preloadPlayerVisualizerOverlay()
      .then(setPlayerVisualizerModule)
      .catch(() => {});
  }

  function openPlayerVisualizer() {
    cancelDeferredVisualizerMount();
    const preloadedModule = loadedPlayerVisualizerOverlayModule;
    flushSync(() => {
      if (preloadedModule) setPlayerVisualizerModule(preloadedModule);
      setShouldMountVisualizer(false);
      setIsPlayerVisualizerOpen(true);
    });
    if (!preloadedModule) preparePlayerVisualizerView();

    // A background WebView can suspend animation frames indefinitely.
    // Keep the immediate loading shell and race the second frame with a timer.
    function mount() {
      cancelDeferredVisualizerMount();
      flushSync(() => setShouldMountVisualizer(true));
    }
    let frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(mount);
    });
    const timeout = window.setTimeout(mount, 250);
    deferredMountRef.current = () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
    };
  }

  function closePlayerVisualizer() {
    cancelDeferredVisualizerMount();
    setShouldMountVisualizer(false);
    setIsPlayerVisualizerOpen(false);
  }

  useEffect(() => {
    if (playerVisualizerModule) return;
    let cancelled = false;
    void preloadPlayerVisualizerOverlay()
      .then((module) => {
        if (!cancelled) setPlayerVisualizerModule(module);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [playerVisualizerModule]);

  useEffect(() => () => cancelDeferredVisualizerMount(), []);

  return (
    <>
      <PlayerBar
        {...playerBarProps}
        onOpenVisualizer={openPlayerVisualizer}
      />
      {isPlayerVisualizerOpen ? (
        shouldMountVisualizer && LoadedPlayerVisualizerOverlay ? (
          <LoadedPlayerVisualizerOverlay
            {...visualizerProps}
            onClose={closePlayerVisualizer}
          />
        ) : (
          <PlayerVisualizerLoadingOverlay
            onClose={closePlayerVisualizer}
            t={visualizerProps.t}
          />
        )
      ) : null}
    </>
  );
}

type AppShellProps = {
  controller: AppController;
};

export function AppShell({ controller }: AppShellProps) {
  const miniPlayer = useMiniPlayer();
  const {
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
    artworkCandidateMessage,
    artworkCandidatePreviewSrc,
    artworkCandidates,
    artworkSearchProgress,
    artworkDraftPath,
    artworkPreviewSrc,
    artworkSearchQuery,
    audioAnalysisPacketRef,
    audioRef,
    availableAppUpdate,
    cancelAlbumTagEditing,
    changeLibrarySidebarSectionOpen,
    changeMcpEnabled,
    changeShuffle,
    changeTrackDetailTab,
    chooseArtwork,
    chooseArtworkCandidate,
    choosePlaylistArtwork,
    closeArtworkCandidateDialog,
    closeTrackDetail,
    createEmptyPlaylist,
    currentLyrics,
    currentTrack,
    cycleRepeatMode,
    deleteSelectedPlaylist,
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
    isShuffle,
    isPreviewingArtworkCandidate,
    isSearchingArtworkCandidates,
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
    openAlbumFromPlaylist,
    openArtworkCandidateDialog,
    openArtworkGoogleSearch,
    openPlaylistAddTracks,
    openSelectedAlbumArtworkEditor,
    openTrackDetail,
    openTrackLyrics,
    overscrollAlbumPanelPointer,
    overscrollAlbumPanelTouch,
    pausePlayback,
    playAlbum,
    playNextTrack,
    playPreviousTrack,
    playPlaylist,
    playPlaylistTrack,
    playQueuedTrack,
    playTrack,
    previewSelectedArtworkCandidate,
    playbackAlbum,
    playbackError,
    playbackSource,
    playerBarRef,
    playlistSortDirection,
    playlistSortMode,
    playlists,
    query,
    queue,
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
    searchAlbumArtworkCandidates,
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
    selectPlaylist,
    selectTrack,
    setAlbumListMode,
    setAlbumSortDirection,
    setAlbumSortMode,
    setAlbumTagDraft,
    setAlbumViewMode,
    setIsLibraryMenuOpen,
    setIsLibrarySettingsOpen,
    setIsSidebarCollapsed,
    setLocale,
    setLyricsOnly,
    setArtworkSearchQuery,
    setPlaybackError,
    setPlaylistSortDirection,
    setPlaylistSortMode,
    setQuery,
    setThemeName,
    setTrackTagDraft,
    setEditingTrackTag,
    setLibraryPath,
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
  } = controller;
  const {
    changeSleepTimer,
    changeScheduledVolume,
    currentTrackIndex,
    enqueueTrackIds,
    handlePlaybackFailure,
    getScheduledDuration,
    getScheduledPosition,
    initialPlaybackVolume,
    isScheduledPlayback,
    moveQueuedTrack,
    playbackGain,
    playbackOptions,
    primaryAudioRef,
    removeQueuedTrack,
    secondaryAudioRef,
    seekScheduledPlayback,
    setPlaybackOptions,
    sleepTimer,
  } = controller;
  const albumPanelGesture = useAlbumPanelGesture({
    onAlbumPanelPointerCancel: (event) => {
      if (event.pointerType === "touch") return;
      albumPanelDragStartRef.current = null;
    },
    onAlbumPanelPointerDown: startAlbumPanelPointerDrag,
    onAlbumPanelPointerMove: overscrollAlbumPanelPointer,
    onAlbumPanelPointerUp: finishAlbumPanelPointerDrag,
    onAlbumPanelTouchCancel: () => {
      albumPanelDragStartRef.current = null;
    },
    onAlbumPanelTouchEnd: finishAlbumPanelTouchDrag,
    onAlbumPanelTouchMove: overscrollAlbumPanelTouch,
    onAlbumPanelTouchStart: startAlbumPanelTouchDrag,
    onAlbumPanelWheel: scrollAlbumPanel,
  });
  const trackLongPress = useTrackLongPress({
    onFinishTrackLongPress: finishTrackLongPress,
    onMoveTrackLongPress: moveTrackLongPress,
    onStartTrackLongPress: startTrackLongPress,
  });
  const remotePlayer = useRemotePlayerSync({ remotePlaybackClockRef });
  const remoteAudioAnalysis = useRemoteAudioAnalysis({ audioAnalysisPacketRef });

  const library = useLibraryController({
    albumBrowserProps: {
      albumSortDirection,
      albumSortMode,
      albumListMode,
      albums: filteredAlbums,
      albumViewMode,
      isSidebarCollapsed,
      isPlaying,
      isTauriRuntime: hasRealBackend,
      lyricsOnly,
      playbackAlbumId: playbackAlbum?.id ?? null,
      onCreatePlaylist: (name) => void createEmptyPlaylist(name),
      onPausePlayback: pausePlayback,
      onPlayAlbum: playAlbum,
      onPlayPlaylist: playPlaylist,
      onPlaylistSortDirectionChange: setPlaylistSortDirection,
      onPlaylistSortModeChange: setPlaylistSortMode,
      onListModeChange: setAlbumListMode,
      onLyricsOnlyChange: setLyricsOnly,
      onOpenTrackLyrics: openTrackLyrics,
      onPlayTrack: playTrack,
      onQueryChange: setQuery,
      onSelectAlbum: selectAlbum,
      onSelectPlaylist: selectPlaylist,
      onSortDirectionChange: setAlbumSortDirection,
      onSortModeChange: setAlbumSortMode,
      onViewModeChange: setAlbumViewMode,
      panelRef: albumsPanelRef,
      playlistSortDirection,
      playlistSortMode,
      playlists,
      query,
      selectedAlbumId: selectedAlbum?.id ?? null,
      selectedPlaylistId,
      t,
    },
    librarySettingsDialogProps: isLibrarySettingsOpen
      ? {
          isScanning,
          isTauriRuntime,
          libraryInfo,
          libraryPath,
          workerInfo: libraryWorkerInfo,
          onChooseFolder: () => void handleChooseFolder(),
          onClose: () => setIsLibrarySettingsOpen(false),
          onLibraryPathChange: setLibraryPath,
          onScan: () => void handleScan(),
          t,
        }
      : null,
    librarySidebarProps: {
      displayedLibraryPath,
      hasAvailableAppUpdate: availableAppUpdate !== null,
      hasCheckedForUpdate,
      isCheckingForUpdate,
      isLibraryMenuOpen,
      isMcpEnabled,
      isSidebarCollapsed,
      isTauriRuntime: hasRealBackend,
      locale,
      mcpError,
      mcpUrl,
      updateInfo,
      onCheckForUpdate: () => void handleCheckForUpdate(),
      onInstallAvailableUpdate: () => void handleInstallAvailableUpdate(),
      onLibraryMenuOpenChange: setIsLibraryMenuOpen,
      onLocaleChange: setLocale,
      onMcpEnabledChange: (enabled) => void changeMcpEnabled(enabled),
      onOpenLibrarySettings: () => setIsLibrarySettingsOpen(true),
      onSectionOpenChange: changeLibrarySidebarSectionOpen,
      onSidebarCollapsedChange: setIsSidebarCollapsed,
      onThemeNameChange: setThemeName,
      remoteAccess,
      sectionOpenState: librarySidebarSectionState,
      t,
      themeName,
    },
  });

  const playback = usePlaybackController({
    playerBarProps: {
      audioRef,
      primaryAudioRef,
      secondaryAudioRef,
      currentTrack,
      currentTrackIndex,
      initialVolume: initialPlaybackVolume,
      getScheduledDuration,
      getScheduledPosition,
      isScheduledPlayback,
      isMiniPlayer: miniPlayer.isMiniPlayer,
      isPlaying,
      isRemoteSynced: isBrowserBackendRuntime,
      isShuffle,
      isTauriRuntime,
      onCycleRepeat: cycleRepeatMode,
      onEnded: handleTrackEnded,
      onNextTrack: () => playNextTrack(),
      onPlaybackError: handlePlaybackFailure,
      onPlaybackOptionsChange: setPlaybackOptions,
      onPlayQueueTrack: playQueuedTrack,
      onMoveQueueTrack: moveQueuedTrack,
      onRemoveQueueTrack: removeQueuedTrack,
      onSaveQueue: controller.saveTrackIdsAsPlaylist,
      onPreviousTrack: playPreviousTrack,
      onSeek: seekTo,
      onSelectCurrentSource: () => {
        if (playbackSource?.type === "playlist") {
          selectPlaylist(playbackSource.playlist);
        } else if (playbackSource?.type === "album") {
          selectAlbum(playbackSource.album);
        }
      },
      onShuffleChange: changeShuffle,
      onTogglePlayback: togglePlayback,
      onToggleMiniPlayer: () => void miniPlayer.toggleMiniPlayer().catch((error: unknown) => setPlaybackError(String(error))),
      onSleepTimerChange: changeSleepTimer,
      onScheduledSeek: seekScheduledPlayback,
      onScheduledVolumeChange: changeScheduledVolume,
      onVolumeChange: setVolume,
      playbackError,
      playbackGain,
      playbackOptions,
      playbackSource,
      queueLength: queue.length,
      queueTracks: queue,
      ref: playerBarRef,
      repeatMode,
      sleepTimer,
      t,
    },
  });

  const tagEditing = useTagEditingController({
    selectedAlbumPanelProps: {
      albumPanelRef,
      albumTagDraft,
      albumTagMessage,
      currentTrack,
      hasAlbumTagChanges,
      isAlbumPanelCollapsed,
      isAlbumTagEditing,
      isSavingAlbumTags,
      ...albumPanelGesture,
      onAlbumTagDraftChange: setAlbumTagDraft,
      onCancelAlbumTagEditing: cancelAlbumTagEditing,
      ...trackLongPress,
      onOpenSelectedAlbumArtworkEditor: openSelectedAlbumArtworkEditor,
      onOpenTrackDetail: openTrackDetail,
      onAddTrackToPlaylist: (track, playlist) => void addTrackToSelectedPlaylist(track, playlist),
      onAddTracksToPlaylist: (tracks, playlist) => void addTracksToSelectedPlaylist(tracks, playlist),
      onPlayTrack: playTrack,
      onEnqueueTrack: (track, placement) => enqueueTrackIds([track.id], placement),
      onSaveAlbumTags: () => void saveAlbumTags(),
      onSelectTrack: selectTrack,
      onStartAlbumTagEditing: startAlbumTagEditing,
      selectedAlbum,
      selectedTrackId,
      playlists,
      t,
      trackEntries: selectedAlbumTrackEntries,
    },
    trackDetailDialogProps: detailTrack && detailAlbum
      ? {
          artworkDraftPath,
          artworkPreviewSrc,
          detailAlbum,
          detailArtworkSrc,
          detailLyrics,
          detailTrack,
          editingTrackTag,
          hasRealBackend,
          hasTrackTagChanges,
          isSavingArtwork,
          isSavingTrackTags,
          isSavingTrackUserState,
          isTauriRuntime,
          onChangeTab: changeTrackDetailTab,
          onChooseArtwork: () => void chooseArtwork(),
          onOpenArtworkCandidateDialog: openArtworkCandidateDialog,
          onClose: closeTrackDetail,
          onSaveArtwork: () => void saveTrackArtwork(),
          onSaveTrackTags: () => void saveTrackTags(),
          onTrackFavoriteChange: (isFavorite) => void saveTrackUserState(isFavorite, detailTrack.rating ?? null),
          onTrackRatingChange: (rating) => void saveTrackUserState(Boolean(detailTrack.isFavorite), rating),
          onTrackTagDraftChange: setTrackTagDraft,
          onTrackTagEditChange: setEditingTrackTag,
          t,
          trackDetailTab,
          trackTagDraft,
          trackTagMessage,
        }
      : null,
  });

  return (
      <main
        className={[
          "app-shell",
          isSidebarCollapsed ? "sidebar-collapsed" : "",
          isAlbumPanelCollapsed ? "album-panel-collapsed" : "",
          miniPlayer.isMiniPlayer ? "mini-player-shell" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <audio ref={primaryAudioRef} preload="metadata" />
        {isTauriRuntime && !isMockDataRuntime ? <audio ref={secondaryAudioRef} preload="auto" /> : null}
        <LibrarySidebar
          {...library.librarySidebarProps}
          tools={isTauriRuntime || isMockDataRuntime ? (
            <>
              <Discovery key={`discovery:${controller.analysisLibraryPath}`} controller={controller} />
              {isTauriRuntime && !isMockDataRuntime ? <PlaylistRecovery onRefresh={controller.refreshLibrary} t={t} /> : null}
              <LibraryTools
                key={`library-tools:${controller.analysisLibraryPath}`}
                albums={controller.albums}
                playlists={playlists}
                libraryPath={controller.analysisLibraryPath}
                t={t}
                onRefresh={controller.refreshLibrary}
                onPlay={controller.playTrackIds}
              />
            </>
          ) : null}
        />

        <AlbumBrowser {...library.albumBrowserProps} />

        {selectedPlaylist ? (
          <SelectedPlaylistPanel
            activeTrackIndex={!isShuffle && playbackSource?.type === "playlist" && playbackSource.playlist.id === selectedPlaylist.id ? currentTrackIndex : null}
            albumPanelRef={albumPanelRef}
            currentTrack={currentTrack}
            isAlbumPanelCollapsed={isAlbumPanelCollapsed}
            {...albumPanelGesture}
            onDeletePlaylist={(playlist) => void deleteSelectedPlaylist(playlist)}
            onJumpToAlbum={openAlbumFromPlaylist}
            onOpenAddTracks={openPlaylistAddTracks}
            onOpenTrackDetail={openTrackDetail}
            onOpenTrackLyrics={openTrackLyrics}
            onEnqueueTrack={(track, placement) => enqueueTrackIds([track.id], placement)}
            onChooseArtwork={choosePlaylistArtwork}
            onPlayPlaylistTrack={playPlaylistTrack}
            onPlayPlaylist={playPlaylist}
            onReloadPlaylist={() => void reloadSelectedPlaylist()}
            onRemoveTrack={(playlist, trackIndex) => void removeTrackFromSelectedPlaylist(playlist, trackIndex)}
            onRenamePlaylist={(playlist, name) => void renameSelectedPlaylist(playlist, name)}
            onReorderTrack={(playlist, fromIndex, toIndex) => void reorderTrackInSelectedPlaylist(playlist, fromIndex, toIndex)}
            onSelectTrack={selectTrack}
            isSavingArtwork={isSavingPlaylistArtwork}
            playlist={selectedPlaylist}
            selectedTrackId={selectedTrackId}
            t={t}
            trackEntries={selectedPlaylistTrackEntries}
          />
        ) : (
          <SelectedAlbumPanel {...tagEditing.selectedAlbumPanelProps} />
        )}

        {shouldShowLibraryStatus && libraryInfo ? (
          <section className="library-status-bar" aria-live="polite">
            <span className="library-status-message">{t(libraryInfo.key, libraryInfo.values)}</span>
            <span className="library-worker-message">{t(libraryWorkerInfo.key, libraryWorkerInfo.values)}</span>
          </section>
        ) : null}

        <PlayerExperience
          playerBarProps={playback.playerBarProps}
          visualizerProps={{
            playerClock: playerBarRef,
            audioRef,
            audioAnalysisPacketRef: remoteAudioAnalysis.audioAnalysisPacketRef,
            currentAlbum: playbackAlbum,
            currentLyrics,
            currentTrack,
            isPlaying,
            queueTracks: queue,
            onNextTrack: () => playNextTrack(),
            onPreviousTrack: playPreviousTrack,
            onQueueTrackPlay: playQueuedTrack,
            onTogglePlayback: togglePlayback,
            preferRemoteAudioAnalysis: isTauriRuntime || isBrowserBackendRuntime || isMockDataRuntime,
            remotePlaybackClockRef: remotePlayer.remotePlaybackClockRef,
            t,
          }}
        />
      {library.librarySettingsDialogProps ? <LibrarySettingsDialog {...library.librarySettingsDialogProps} /> : null}
      {tagEditing.trackDetailDialogProps ? <TrackDetailDialog {...tagEditing.trackDetailDialogProps} /> : null}
      {isArtworkCandidateDialogOpen && hasRealBackend && isTauriRuntime ? (
        <ArtworkCandidateDialog
          artworkCandidateMessage={artworkCandidateMessage}
          artworkCandidatePreviewSrc={artworkCandidatePreviewSrc}
          artworkCandidates={artworkCandidates}
          artworkSearchProgress={artworkSearchProgress}
          artworkSearchQuery={artworkSearchQuery}
          canSaveArtwork={Boolean(artworkDraftPath.trim())}
          editingAlbum={detailAlbum}
          isInspectingArtworkRelease={isInspectingArtworkRelease}
          isPreviewingArtworkCandidate={isPreviewingArtworkCandidate}
          isSavingArtwork={isSavingArtwork}
          isSearchingArtworkCandidates={isSearchingArtworkCandidates}
          onArtworkSearchQueryChange={setArtworkSearchQuery}
          onChooseCandidate={(candidate) => void chooseArtworkCandidate(candidate)}
          onClose={closeArtworkCandidateDialog}
          onOpenGoogleSearch={() => void openArtworkGoogleSearch()}
          onPreviewSelectedArtwork={() => void previewSelectedArtworkCandidate()}
          onSaveArtwork={() => void saveTrackArtwork()}
          onSearchCandidates={() => void searchAlbumArtworkCandidates()}
          selectedArtworkCandidateId={selectedArtworkCandidateId}
          selectedArtworkRelease={selectedArtworkRelease}
          t={t}
        />
      ) : null}
      </main>
  );
}
