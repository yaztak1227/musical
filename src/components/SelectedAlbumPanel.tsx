import { useState, type CSSProperties, type PointerEvent, type RefObject, type TouchEvent } from "react";
import { Check, Heart, ListPlus, Pencil, Play, Plus, Save, ScrollText, Star, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import { formatTrackDuration } from "@/lib/formatUtils";
import { getArtworkSrc, localizeLibraryText } from "@/lib/libraryUtils";
import { prepareMarquee } from "@/lib/marqueeUtils";
import type { AlbumTagDraft } from "@/lib/tagEditing";
import type { I18nMessage, TFunction } from "@/types/app";
import type { Album, EntityId, Playlist, Track } from "@/types/audio";
import type { QueuePlacement } from "@/features/playback/domain/playbackQueue";

type TrackDetailTab = "info" | "lyrics" | "artwork";

export type LibraryTrackEntry = {
  album: Album;
  track: Track;
  trackIndex: number;
};

type SelectedAlbumPanelProps = {
  albumPanelRef: RefObject<HTMLElement | null>;
  albumTagDraft: AlbumTagDraft;
  albumTagMessage: I18nMessage | null;
  currentTrack: Track | null;
  hasAlbumTagChanges: boolean;
  isAlbumPanelCollapsed: boolean;
  isAlbumTagEditing: boolean;
  isSavingAlbumTags: boolean;
  onAlbumPanelPointerCancel: (event: PointerEvent<HTMLElement>) => void;
  onAlbumPanelPointerDown: (event: PointerEvent<HTMLElement>) => void;
  onAlbumPanelPointerMove: (event: PointerEvent<HTMLElement>) => void;
  onAlbumPanelPointerUp: (event: PointerEvent<HTMLElement>) => void;
  onAlbumPanelTouchCancel: () => void;
  onAlbumPanelTouchEnd: (event: TouchEvent) => void;
  onAlbumPanelTouchMove: (event: TouchEvent) => void;
  onAlbumPanelTouchStart: (event: TouchEvent) => void;
  onAlbumPanelWheel: (deltaY: number) => void;
  onAlbumTagDraftChange: (draft: AlbumTagDraft | ((draft: AlbumTagDraft) => AlbumTagDraft)) => void;
  onCancelAlbumTagEditing: () => void;
  onFinishTrackLongPress: (event: PointerEvent<HTMLButtonElement>) => void;
  onMoveTrackLongPress: (event: PointerEvent<HTMLButtonElement>, track: Track) => void;
  onOpenSelectedAlbumArtworkEditor: () => void;
  onOpenTrackDetail: (track: Track, tab?: TrackDetailTab) => void;
  onAddTrackToPlaylist: (track: Track, playlist: Playlist) => void;
  onAddTracksToPlaylist: (tracks: Track[], playlist: Playlist) => void;
  onPlayTrack: (track: Track, albumId: EntityId) => void;
  onEnqueueTrack: (track: Track, placement: QueuePlacement) => void;
  onSaveAlbumTags: () => void;
  onSelectTrack: (track: Track) => void;
  onStartAlbumTagEditing: () => void;
  onStartTrackLongPress: (event: PointerEvent<HTMLButtonElement>, track: Track) => void;
  selectedAlbum: Album | null;
  selectedTrackId: EntityId | null;
  playlists: Playlist[];
  t: TFunction;
  trackEntries: LibraryTrackEntry[];
};

export function SelectedAlbumPanel({
  albumPanelRef,
  albumTagDraft,
  albumTagMessage,
  currentTrack,
  hasAlbumTagChanges,
  isAlbumPanelCollapsed,
  isAlbumTagEditing,
  isSavingAlbumTags,
  onAlbumPanelPointerCancel,
  onAlbumPanelPointerDown,
  onAlbumPanelPointerMove,
  onAlbumPanelPointerUp,
  onAlbumPanelTouchCancel,
  onAlbumPanelTouchEnd,
  onAlbumPanelTouchMove,
  onAlbumPanelTouchStart,
  onAlbumPanelWheel,
  onAlbumTagDraftChange,
  onCancelAlbumTagEditing,
  onFinishTrackLongPress,
  onMoveTrackLongPress,
  onOpenSelectedAlbumArtworkEditor,
  onOpenTrackDetail,
  onAddTrackToPlaylist,
  onAddTracksToPlaylist,
  onPlayTrack,
  onEnqueueTrack,
  onSaveAlbumTags,
  onSelectTrack,
  onStartAlbumTagEditing,
  onStartTrackLongPress,
  selectedAlbum,
  selectedTrackId,
  playlists,
  t,
  trackEntries,
}: SelectedAlbumPanelProps) {
  const [isAlbumPlaylistMenuOpen, setIsAlbumPlaylistMenuOpen] = useState(false);
  const [playlistMenuTrackId, setPlaylistMenuTrackId] = useState<EntityId | null>(null);
  const [queueMenuTrackId, setQueueMenuTrackId] = useState<EntityId | null>(null);
  const selectedAlbumArtworkSrc = selectedAlbum ? getArtworkSrc(selectedAlbum) : "";
  const hasAlbumSaveSuccess =
    albumTagMessage?.key === "tags.saved" || albumTagMessage?.key === "tags.partialSaved" || albumTagMessage?.key === "tags.mockSaved";
  const albumPanelStyle = selectedAlbumArtworkSrc
    ? ({ "--selected-artwork-bg": `url("${selectedAlbumArtworkSrc.replace(/"/g, '\\"')}")` } as CSSProperties)
    : undefined;

  return (
    <section
      aria-label={t("library.selectedAlbumLabel")}
      className={[
        isAlbumPanelCollapsed ? "album-panel collapsed" : "album-panel",
        selectedAlbumArtworkSrc ? "has-artwork-bg" : "",
        hasAlbumSaveSuccess ? "save-success" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      data-state={isAlbumPanelCollapsed ? "collapsed" : "expanded"}
      onPointerCancel={onAlbumPanelPointerCancel}
      onPointerDown={onAlbumPanelPointerDown}
      onPointerMove={onAlbumPanelPointerMove}
      onPointerUp={onAlbumPanelPointerUp}
      onTouchCancel={onAlbumPanelTouchCancel}
      onTouchEnd={onAlbumPanelTouchEnd}
      onTouchMove={onAlbumPanelTouchMove}
      onTouchStart={onAlbumPanelTouchStart}
      onWheel={(event) => onAlbumPanelWheel(event.deltaY)}
      ref={albumPanelRef}
      style={albumPanelStyle}
    >
      {selectedAlbum ? (
        <>
          <div className="album-artwork-edit-target">
            {selectedAlbumArtworkSrc ? (
              <img
                className="album-art"
                alt={t("album.artworkAlt", { album: localizeLibraryText(selectedAlbum.title, t) })}
                src={selectedAlbumArtworkSrc}
              />
            ) : (
              <div className="album-art placeholder-art" aria-hidden="true">
                {selectedAlbum.title.charAt(0).toUpperCase()}
              </div>
            )}
            {selectedAlbum.tracks.length > 0 ? (
              <Button
                aria-label={t("trackDetail.editArtwork")}
                className="album-artwork-edit-button icon-button"
                onClick={onOpenSelectedAlbumArtworkEditor}
                title={t("trackDetail.editArtwork")}
                type="button"
                variant="outline"
              >
                <Pencil />
              </Button>
            ) : null}
          </div>

          <div className="album-detail">
            {isAlbumTagEditing ? (
              <form
                className="album-tag-form"
                data-keyboard-scope="text"
                onSubmit={(event) => {
                  event.preventDefault();
                  onSaveAlbumTags();
                }}
              >
                <label>
                  <span>{t("tags.album")}</span>
                  <Input
                    onChange={(event) => {
                      const nextValue = event.currentTarget.value;
                      onAlbumTagDraftChange((value) => ({ ...value, album: nextValue }));
                    }}
                    value={albumTagDraft.album}
                  />
                </label>
                <label>
                  <span>{t("tags.albumArtist")}</span>
                  <Input
                    onChange={(event) => {
                      const nextValue = event.currentTarget.value;
                      onAlbumTagDraftChange((value) => ({ ...value, albumArtist: nextValue }));
                    }}
                    value={albumTagDraft.albumArtist}
                  />
                </label>
                <label>
                  <span>{t("tags.artist")}</span>
                  <Input
                    onChange={(event) => {
                      const nextValue = event.currentTarget.value;
                      onAlbumTagDraftChange((value) => ({ ...value, artist: nextValue }));
                    }}
                    value={albumTagDraft.artist}
                  />
                </label>
                <div className="album-tag-form-row">
                  <label>
                    <span>{t("tags.year")}</span>
                    <Input
                      inputMode="numeric"
                      onChange={(event) => {
                        const nextValue = event.currentTarget.value;
                        onAlbumTagDraftChange((value) => ({ ...value, year: nextValue }));
                      }}
                      value={albumTagDraft.year}
                    />
                  </label>
                  <label>
                    <span>{t("tags.genre")}</span>
                    <Input
                      onChange={(event) => {
                        const nextValue = event.currentTarget.value;
                        onAlbumTagDraftChange((value) => ({ ...value, genre: nextValue }));
                      }}
                      value={albumTagDraft.genre}
                    />
                  </label>
                </div>
                <p className="tag-edit-note">{t("tags.albumWide", { count: selectedAlbum.tracks.length })}</p>
                <div className="album-tag-actions">
                  <Button className={hasAlbumSaveSuccess ? "save-button saved" : "save-button"} disabled={!hasAlbumTagChanges || isSavingAlbumTags} type="submit">
                    {hasAlbumSaveSuccess ? <Check /> : <Save />}
                    {isSavingAlbumTags ? t("tags.saving") : t("tags.save")}
                  </Button>
                  <Button disabled={isSavingAlbumTags} onClick={onCancelAlbumTagEditing} type="button" variant="outline">
                    <X />
                    {t("tags.cancel")}
                  </Button>
                </div>
              </form>
            ) : (
              <>
                <p className="eyebrow">{selectedAlbum.yearLabel ?? selectedAlbum.year ?? t("library.fallbackYear")}</p>
                <button
                  aria-label={t("tags.editSelected")}
                  className="album-title-edit-button"
                  onClick={onStartAlbumTagEditing}
                  type="button"
                >
                  <h2>{localizeLibraryText(selectedAlbum.title, t)}</h2>
                  <Pencil aria-hidden="true" />
                </button>
                <p>{localizeLibraryText(selectedAlbum.artist, t)}</p>
                {selectedAlbum.genre ? <p className="album-genre">{selectedAlbum.genre}</p> : null}
                <div className="album-playlist-add-wrap">
                  <Button
                    aria-expanded={isAlbumPlaylistMenuOpen}
                    aria-label={t("playlists.addAlbumTracks", { album: localizeLibraryText(selectedAlbum.title, t) })}
                    disabled={playlists.length === 0 || selectedAlbum.tracks.length === 0}
                    onClick={() => setIsAlbumPlaylistMenuOpen((value) => !value)}
                    title={playlists.length === 0 ? t("playlists.noPlaylists") : t("playlists.addAlbumTracks", { album: localizeLibraryText(selectedAlbum.title, t) })}
                    type="button"
                    variant="outline"
                  >
                    <Plus aria-hidden="true" />
                    <span>{t("playlists.addAllTracks")}</span>
                  </Button>
                  {isAlbumPlaylistMenuOpen ? (
                    <div className="track-playlist-menu album-playlist-menu" role="menu" aria-label={t("playlists.chooseDestination")}>
                      {playlists.map((playlist) => {
                        const existingTrackIds = new Set(playlist.tracks.map((playlistTrack) => String(playlistTrack.id)));
                        const newTrackCount = selectedAlbum.tracks.filter((track) => !existingTrackIds.has(String(track.id))).length;
                        return (
                          <button
                            disabled={newTrackCount === 0}
                            key={playlist.id}
                            onClick={() => {
                              onAddTracksToPlaylist(selectedAlbum.tracks, playlist);
                              setIsAlbumPlaylistMenuOpen(false);
                            }}
                            role="menuitem"
                            type="button"
                          >
                            <span>{playlist.name}</span>
                            <small>
                              {newTrackCount === 0
                                ? t("playlists.alreadyAdded")
                                : t("playlists.newTrackCount", { count: newTrackCount })}
                            </small>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              </>
            )}
            {albumTagMessage ? (
              <p className="tag-edit-message" aria-live="polite">
                {t(albumTagMessage.key, albumTagMessage.values)}
              </p>
            ) : null}
          </div>

          <Separator />
          <ol className="track-list">
            {trackEntries.map(({ album, track }, displayIndex) => {
              const trackRowClassName = [
                "track-list-row",
                track.id === currentTrack?.id ? "active-track-row" : "",
                track.id === selectedTrackId ? "selected-track-row" : "",
              ]
                .filter(Boolean)
                .join(" ");

              return (
                <li className={trackRowClassName} key={track.id}>
                  <span className="track-title-cell">
                    <span className="track-action-slot">
                      <span className="track-number" aria-hidden="true">
                        {displayIndex + 1}
                      </span>
                      <button
                        aria-label={`${t("player.play")} ${localizeLibraryText(track.title, t)}`}
                        className="track-play-button musical-ripple-button"
                        onClick={() => onPlayTrack(track, album.id)}
                        title={`${t("player.play")} ${localizeLibraryText(track.title, t)}`}
                        type="button"
                      >
                        <Play aria-hidden="true" />
                      </button>
                    </span>
                    <Button
                      aria-label={localizeLibraryText(track.title, t)}
                      className="track-select-button"
                      onFocus={prepareMarquee}
                      onMouseEnter={prepareMarquee}
                      onClick={() => onSelectTrack(track)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        onOpenTrackDetail(track);
                      }}
                      onPointerCancel={onFinishTrackLongPress}
                      onPointerDown={(event) => onStartTrackLongPress(event, track)}
                      onPointerLeave={onFinishTrackLongPress}
                      onPointerMove={(event) => onMoveTrackLongPress(event, track)}
                      onPointerUp={onFinishTrackLongPress}
                      variant="outline"
                      type="button"
                    >
                      <span className="track-title-wrap marquee-wrap">
                        <span className="track-title marquee-text">
                          <span className="track-name">{localizeLibraryText(track.title, t)}</span>
                          <span aria-hidden="true" className="track-album-meta">
                            {localizeLibraryText(album.title, t)} / {localizeLibraryText(track.artist || album.artist, t)}
                          </span>
                        </span>
                      </span>
                    </Button>
                    {track.hasLyrics || track.lyrics?.trim() ? (
                      <button
                        aria-label={t("trackDetail.showLyrics", { track: localizeLibraryText(track.title, t) })}
                        className="track-lyrics-button has-lyrics-icon"
                        onClick={() => onOpenTrackDetail(track, "lyrics")}
                        title={t("trackDetail.lyricsTab")}
                        type="button"
                      >
                        <ScrollText aria-hidden="true" />
                        <span className="sr-only">{t("trackDetail.lyricsTab")}</span>
                      </button>
                    ) : null}
                    {track.isFavorite || track.rating ? (
                      <span
                        aria-label={t("trackDetail.userStateSummary", {
                          favorite: track.isFavorite ? t("trackDetail.favorite") : t("trackDetail.notFavorite"),
                          rating: track.rating ?? 0,
                        })}
                        className="track-user-state-badges"
                        title={t("trackDetail.userStateSummary", {
                          favorite: track.isFavorite ? t("trackDetail.favorite") : t("trackDetail.notFavorite"),
                          rating: track.rating ?? 0,
                        })}
                      >
                        {track.isFavorite ? <Heart aria-hidden="true" /> : null}
                        {track.rating ? (
                          <span className="track-rating-badge">
                            <Star aria-hidden="true" />
                            {track.rating}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                  </span>
                  <span className="track-row-actions">
                    <small>{formatTrackDuration(track)}</small>
                    <span className="track-playlist-add-wrap">
                      <button
                        aria-expanded={queueMenuTrackId === track.id}
                        aria-label={t("playlists.trackActions", { track: localizeLibraryText(track.title, t) })}
                        className="track-playlist-add-button"
                        onClick={() => {
                          setPlaylistMenuTrackId(null);
                          setQueueMenuTrackId((id) => id === track.id ? null : track.id);
                        }}
                        title={t("playbackExtra.addToQueue")}
                        type="button"
                      >
                        <ListPlus aria-hidden="true" />
                      </button>
                      {queueMenuTrackId === track.id ? (
                        <div className="track-playlist-menu" role="menu" aria-label={t("player.queue")}>
                          <button onClick={() => { onEnqueueTrack(track, "next"); setQueueMenuTrackId(null); }} role="menuitem" type="button">
                            {t("playbackExtra.playNext")}
                          </button>
                          <button onClick={() => { onEnqueueTrack(track, "end"); setQueueMenuTrackId(null); }} role="menuitem" type="button">
                            {t("playbackExtra.addToQueue")}
                          </button>
                        </div>
                      ) : null}
                    </span>
                    <span className="track-playlist-add-wrap">
                      <button
                        aria-expanded={playlistMenuTrackId === track.id}
                        aria-label={t("playlists.addTrack", { track: localizeLibraryText(track.title, t) })}
                        className="track-playlist-add-button"
                        disabled={playlists.length === 0}
                        onClick={() => {
                          setQueueMenuTrackId(null);
                          setPlaylistMenuTrackId((currentTrackId) => (currentTrackId === track.id ? null : track.id));
                        }}
                        title={playlists.length === 0 ? t("playlists.noPlaylists") : t("playlists.addTrack", { track: localizeLibraryText(track.title, t) })}
                        type="button"
                      >
                        <Plus aria-hidden="true" />
                      </button>
                      {playlistMenuTrackId === track.id ? (
                        <div className="track-playlist-menu" role="menu" aria-label={t("playlists.chooseDestination")}>
                          {playlists.map((playlist) => {
                            const isAlreadyAdded = playlist.tracks.some((playlistTrack) => playlistTrack.id === track.id);
                            return (
                              <button
                                disabled={isAlreadyAdded}
                                key={playlist.id}
                                onClick={() => {
                                  onAddTrackToPlaylist(track, playlist);
                                  setPlaylistMenuTrackId(null);
                                }}
                                role="menuitem"
                                type="button"
                              >
                                <span>{playlist.name}</span>
                                <small>{isAlreadyAdded ? t("playlists.alreadyAdded") : t("playlists.trackCount", { count: playlist.trackCount })}</small>
                              </button>
                            );
                          })}
                        </div>
                      ) : null}
                    </span>
                  </span>
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <div className="empty-detail">
          <h2>{t("library.emptyTitle")}</h2>
          <p>{t("library.emptyDescription")}</p>
        </div>
      )}
    </section>
  );
}
