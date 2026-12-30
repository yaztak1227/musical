import type { Album, EntityId, Track } from "@/types/audio";

export type QueuePlacement = "next" | "end";

export function insertQueueTracks<T>(queue: readonly T[], additions: readonly T[], currentIndex: number, placement: QueuePlacement) {
  const insertAt = placement === "next" && currentIndex >= 0 ? currentIndex + 1 : queue.length;
  return [...queue.slice(0, insertAt), ...additions, ...queue.slice(insertAt)];
}

export function moveQueueTrack<T>(queue: readonly T[], from: number, to: number, currentIndex: number) {
  if (from < 0 || to < 0 || from >= queue.length || to >= queue.length || from === to) {
    return { queue, currentIndex };
  }
  const order = queue.map((_, index) => index);
  order.splice(to, 0, ...order.splice(from, 1));
  return { queue: order.map((index) => queue[index]), currentIndex: order.indexOf(currentIndex) };
}

export function getActiveQueueIndex(queue: readonly EntityId[], trackId: EntityId | null, indexHint: number | null) {
  if (trackId === null) return -1;
  return indexHint !== null && queue[indexHint] === trackId ? indexHint : queue.indexOf(trackId);
}

export function shuffleTracks(tracks: Track[]) {
  const shuffledTracks = [...tracks];
  for (let index = shuffledTracks.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [shuffledTracks[index], shuffledTracks[randomIndex]] = [shuffledTracks[randomIndex], shuffledTracks[index]];
  }
  return shuffledTracks;
}

export function getAlbumQueueTracks(album: Album, isShuffle: boolean, startTrack: Track | null = null) {
  return getToggledQueueTracks(album.tracks, isShuffle, startTrack);
}

export function getToggledQueueTracks(sourceTracks: Track[], isShuffle: boolean, currentTrack: Track | null, sourceIndex?: number) {
  if (!isShuffle) return sourceTracks;
  if (!currentTrack) return shuffleTracks(sourceTracks);
  const index = sourceIndex !== undefined && sourceTracks[sourceIndex]?.id === currentTrack.id
    ? sourceIndex : sourceTracks.findIndex((track) => track.id === currentTrack.id);
  if (index < 0) return shuffleTracks(sourceTracks);
  const remainder = sourceTracks.filter((_, entryIndex) => entryIndex !== index);
  return [currentTrack, ...shuffleTracks(remainder)];
}
