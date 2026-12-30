import { getActiveQueueIndex } from "../domain/playbackQueue";
import type { Album, EntityId, LibrarySnapshot } from "@/types/audio";

const playbackSessionKey = "musical.playbackSession";
const playbackOptionsKey = "musical.playbackOptions";

export type PlaybackSession = {
  albumId: EntityId | null;
  playlistId: EntityId | null;
  queueTrackIds: EntityId[];
  currentTrackId: EntityId | null;
  currentIndex: number;
  position: number;
  volume: number;
};

export type PlaybackOptions = {
  normalizeVolume: boolean;
  preloadNext: boolean;
  skipPlaybackErrors: boolean;
};

function isEntityId(value: unknown): value is EntityId {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function readStorage(key: string): Record<string, unknown> | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: object) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Playback is also usable when storage is unavailable.
  }
}

export function getPlaybackSession(): PlaybackSession | null {
  const value = readStorage(playbackSessionKey);
  if (!value || !Array.isArray(value.queueTrackIds) || !value.queueTrackIds.every(isEntityId)) return null;
  return {
    albumId: isEntityId(value.albumId) ? value.albumId : null,
    playlistId: isEntityId(value.playlistId) ? value.playlistId : null,
    queueTrackIds: value.queueTrackIds,
    currentTrackId: isEntityId(value.currentTrackId) ? value.currentTrackId : null,
    currentIndex: typeof value.currentIndex === "number" && Number.isInteger(value.currentIndex) ? value.currentIndex : -1,
    position: typeof value.position === "number" && Number.isFinite(value.position) ? Math.max(0, value.position) : 0,
    volume: typeof value.volume === "number" && Number.isFinite(value.volume) ? Math.max(0, Math.min(1, value.volume)) : 0.85,
  };
}

export function storePlaybackSession(session: PlaybackSession) {
  writeStorage(playbackSessionKey, session);
}

export function restorePlaybackSession(session: PlaybackSession | null, albums: Album[], playlists: LibrarySnapshot["playlists"]) {
  if (!session) return null;
  const tracks = new Map(albums.flatMap((album) => album.tracks.map((track) => [track.id, { track, album }] as const)));
  const originalIndex = getActiveQueueIndex(session.queueTrackIds, session.currentTrackId, session.currentIndex);
  const index = session.queueTrackIds.slice(0, originalIndex).filter((id) => tracks.has(id)).length;
  const queueTrackIds = session.queueTrackIds.filter((id) => tracks.has(id));
  const savedTrack = session.currentTrackId !== null ? tracks.get(session.currentTrackId) : undefined;
  const currentIndex = savedTrack && originalIndex >= 0 ? index : queueTrackIds.length ? 0 : -1;
  const current = savedTrack ?? tracks.get(queueTrackIds[currentIndex]);
  if (!current && session.queueTrackIds.length > 0) return null;
  return {
    ...session,
    albumId: albums.some((album) => album.id === session.albumId) ? session.albumId : current?.album.id ?? null,
    playlistId: playlists?.some((playlist) => playlist.id === session.playlistId) ? session.playlistId : null,
    queueTrackIds,
    currentIndex,
    track: current?.track ?? null,
    position: savedTrack ? session.position : 0,
  };
}

export function getPlaybackOptions(): PlaybackOptions {
  const value = readStorage(playbackOptionsKey);
  return {
    normalizeVolume: value?.normalizeVolume === true,
    preloadNext: value?.preloadNext !== false,
    skipPlaybackErrors: value?.skipPlaybackErrors !== false,
  };
}

export function storePlaybackOptions(options: PlaybackOptions) {
  writeStorage(playbackOptionsKey, options);
}
