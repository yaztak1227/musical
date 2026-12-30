import type { EntityId, Track } from "@/types/audio";
import type { SoundProfile } from "./mix";

export type SoundAnalysisStatus = {
  libraryPath: string;
  running: boolean;
  paused: boolean;
  failed: number;
  completed: number;
  total: number;
};

export type SoundProfileUpdated = {
  libraryPath: string;
  profile: SoundProfile;
};

export type SoundAnalysisAction = "sync" | "refresh" | "start" | "stop";

export function soundAnalysisPriorityIds(
  currentId: EntityId | null,
  queue: ReadonlyArray<Pick<Track, "id">>,
  currentIndex: number,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (id: EntityId | null | undefined) => {
    if (id == null) return;
    const key = String(id);
    if (!seen.has(key)) {
      ids.push(key);
      seen.add(key);
    }
  };
  add(currentId);
  const firstNext = Math.max(0, currentIndex + 1);
  for (let index = firstNext; index < queue.length && ids.length < 5; index++) add(queue[index].id);
  return ids;
}
