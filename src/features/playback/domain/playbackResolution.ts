import type { RepeatMode } from "@/types/app";
import type { EntityId, Track } from "@/types/audio";

export type PlaybackResolutionState = {
  currentTrackIndex: number;
  isShuffle: boolean;
  playbackAlbumId: EntityId | null;
  queue: Track[];
  repeatMode: RepeatMode;
  selectedAlbumId: EntityId | null;
};

export type EndedTrackResolution =
  | { type: "idle" }
  | { type: "play-track"; index: number; nextQueue: Track[] | null; track: Track }
  | { type: "restart-track" }
  | { type: "stop-at-start" };

export function getNextTrack(state: Pick<PlaybackResolutionState, "currentTrackIndex" | "queue" | "repeatMode">) {
  return state.queue[getNextTrackIndex(state)] ?? null;
}

export function getNextTrackIndex(state: Pick<PlaybackResolutionState, "currentTrackIndex" | "queue" | "repeatMode">) {
  if (state.queue.length === 0) return -1;
  if (state.currentTrackIndex < state.queue.length - 1) return state.currentTrackIndex + 1;
  return state.repeatMode === "all" ? 0 : -1;
}

export function resolveEndedTrack(
  state: PlaybackResolutionState | null,
  shuffleTracks: (tracks: Track[]) => Track[],
): EndedTrackResolution {
  if (!state) return { type: "idle" };

  if (state.repeatMode === "one") return { type: "restart-track" };

  if (state.queue.length === 0) return { type: "stop-at-start" };

  if (state.currentTrackIndex >= 0 && state.currentTrackIndex < state.queue.length - 1) {
    const index = state.currentTrackIndex + 1;
    const nextTrack = state.queue[index];
    return nextTrack ? { type: "play-track", index, nextQueue: null, track: nextTrack } : { type: "idle" };
  }

  if (state.repeatMode !== "all") return { type: "stop-at-start" };

  if (state.isShuffle) {
    const nextQueue = shuffleTracks(state.queue);
    const nextTrack = nextQueue[0];
    return nextTrack ? { type: "play-track", index: 0, nextQueue, track: nextTrack } : { type: "idle" };
  }

  const nextTrack = state.queue[0];
  return nextTrack ? { type: "play-track", index: 0, nextQueue: null, track: nextTrack } : { type: "idle" };
}
