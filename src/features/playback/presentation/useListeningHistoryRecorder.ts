import { useEffect, useRef } from "react";
import type { EntityId } from "@/types/audio";
import { isMockDataRuntime, isTauriRuntime } from "@/lib/backend";
import { recordListeningHistory } from "@/features/library/infrastructure/libraryManagementBridge";
import { advanceListeningEpisode, emptyListeningEpisode } from "../domain/listeningEpisode";

export function useListeningHistoryRecorder(
  trackId: EntityId | null,
  libraryPath: string,
  isPlaying: boolean,
  episodeVersion: number,
  getPosition: () => number,
) {
  const latest = useRef({ isPlaying, getPosition });
  latest.current = { isPlaying, getPosition };

  useEffect(() => {
    if (!isTauriRuntime || isMockDataRuntime || !libraryPath || trackId === null) return;
    let episode = emptyListeningEpisode();
    const timer = window.setInterval(() => {
      const { episode: next, shouldRecord } = advanceListeningEpisode(
        episode, latest.current.getPosition(), performance.now(), latest.current.isPlaying,
      );
      episode = next;
      if (shouldRecord) {
        void recordListeningHistory(String(trackId)).catch(() => {
          // A history write must not interrupt playback.
        });
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [trackId, libraryPath, episodeVersion]);
}
