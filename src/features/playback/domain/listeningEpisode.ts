export type ListeningEpisode = {
  lastPosition: number | null;
  lastTickAt: number | null;
  playedSeconds: number;
  recorded: boolean;
};

export const emptyListeningEpisode = (): ListeningEpisode => ({
  lastPosition: null,
  lastTickAt: null,
  playedSeconds: 0,
  recorded: false,
});

export function advanceListeningEpisode(
  previous: ListeningEpisode,
  position: number,
  tickAt: number,
  isPlaying: boolean,
): { episode: ListeningEpisode; shouldRecord: boolean } {
  if (!Number.isFinite(position) || position < 0) return { episode: previous, shouldRecord: false };
  const episode = { ...previous };
  const delta = episode.lastPosition === null ? 0 : position - episode.lastPosition;
  const elapsed = episode.lastTickAt === null ? 0 : (tickAt - episode.lastTickAt) / 1000;
  episode.lastPosition = position;
  episode.lastTickAt = tickAt;

  if (isPlaying && delta > 0 && elapsed > 0 && delta <= elapsed + 0.75) {
    episode.playedSeconds += delta;
  }

  const shouldRecord = !episode.recorded && episode.playedSeconds >= 1;
  if (shouldRecord) episode.recorded = true;
  return { episode, shouldRecord };
}
