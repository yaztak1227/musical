import type { Album, EntityId, Playlist, Track } from "@/types/audio";
import type { SoundProfile } from "@/features/discovery/mix";

export type PlaybackStat = { playCount: number; lastPlayedAt: number };
export type HistoryEntry = { trackId: string; playedAt: number };
export type HistorySnapshot = { enabled: boolean; stats: Record<string, PlaybackStat> };

export type SmartRules = {
  artist: string;
  genre: string;
  decade: number | null;
  favoritesOnly: boolean;
  minimumRating: number | null;
  addedWithinDays: number | null;
  minBpm: number | null;
  maxBpm: number | null;
  minEnergy: number | null;
  maxEnergy: number | null;
  playbackStatus: "any" | "unplayed" | "notWithin30Days";
  analysisStatus: "any" | "analyzed" | "unanalyzed";
};

export const emptySmartRules: SmartRules = {
  artist: "",
  genre: "",
  decade: null,
  favoritesOnly: false,
  minimumRating: null,
  addedWithinDays: null,
  minBpm: null,
  maxBpm: null,
  minEnergy: null,
  maxEnergy: null,
  playbackStatus: "any",
  analysisStatus: "any",
};

export type SmartPlaylist = { id: string; name: string; rules: SmartRules };

export type TrackCatalogEntry = {
  addedAt: number | null;
  year: number | null;
  genre: string | null;
  missingCoreTags: boolean | null;
};

export type LibraryManagementSnapshot = {
  autoUpdate: boolean;
  smartPlaylists: SmartPlaylist[];
  catalog: Record<string, TrackCatalogEntry>;
  sidecarLyrics: string[];
  history: HistorySnapshot;
};

export type LibraryTrack = {
  track: Track;
  albumTitle: string;
  year: number | null;
  genre: string | null;
  missingMetadata: boolean;
  missingArtwork: boolean;
  missingLyrics: boolean;
  addedAt: number | null;
  playCount: number;
  lastPlayedAt: number | null;
  soundProfile: SoundProfile | null;
};

export type LibraryView = "all" | "recent" | "history" | "duplicates" | "missingMetadata" | "missingArtwork" | "missingLyrics";

const millisecondsPerDay = 86_400_000;
const duplicateDurationTolerance = 2;

function normalized(value: string) {
  return value.normalize("NFC").trim().toLowerCase();
}

export function makeLibraryTracks(
  albums: Album[],
  catalog: LibraryManagementSnapshot["catalog"],
  sidecarLyrics: string[] = [],
  history: HistorySnapshot = { enabled: true, stats: {} },
  profiles: Map<string, SoundProfile> = new Map(),
): LibraryTrack[] {
  const tracksWithSidecars = new Set(sidecarLyrics);
  return albums.flatMap((album) => album.tracks.map((track) => {
    const entry = catalog[String(track.id)];
    const hasTrackMetadata = typeof entry?.missingCoreTags === "boolean";
    const year = hasTrackMetadata ? entry.year : album.year;
    const genre = hasTrackMetadata ? entry.genre : album.genre ?? null;
    const missingCoreTags = entry?.missingCoreTags ?? (
      !track.title || !track.artist || track.artist === "Unknown Artist" || album.title === "Other Album"
    );
    return {
      track,
      albumTitle: album.title,
      year,
      genre,
      missingMetadata: missingCoreTags || !genre || year == null,
      missingArtwork: !(album.artworkPath || album.coverUrl),
      missingLyrics: !track.hasLyrics && !track.lyrics?.trim() && !tracksWithSidecars.has(String(track.id)),
      addedAt: entry?.addedAt ?? null,
      playCount: history.stats[String(track.id)]?.playCount ?? 0,
      lastPlayedAt: history.stats[String(track.id)]?.lastPlayedAt ?? null,
      soundProfile: profiles.get(String(track.id)) ?? null,
    };
  }));
}

function matchSmartRules(row: LibraryTrack, rules: SmartRules, now: number) {
  if (rules.artist && normalized(row.track.artist) !== normalized(rules.artist)) return false;
  if (rules.genre && normalized(row.genre ?? "") !== normalized(rules.genre)) return false;
  if (rules.decade !== null && (row.year === null || Math.floor(row.year / 10) * 10 !== rules.decade)) return false;
  if (rules.favoritesOnly && !row.track.isFavorite) return false;
  if (rules.minimumRating !== null && (row.track.rating ?? 0) < rules.minimumRating) return false;
  if (rules.playbackStatus === "unplayed" && row.playCount > 0) return false;
  if (rules.playbackStatus === "notWithin30Days" && row.lastPlayedAt !== null && row.lastPlayedAt >= now - 30 * millisecondsPerDay) return false;
  if (rules.analysisStatus === "analyzed" && !row.soundProfile) return false;
  if (rules.analysisStatus === "unanalyzed" && row.soundProfile) return false;
  if (rules.minBpm !== null && (row.soundProfile?.bpm == null || row.soundProfile.bpm < rules.minBpm)) return false;
  if (rules.maxBpm !== null && (row.soundProfile?.bpm == null || row.soundProfile.bpm > rules.maxBpm)) return false;
  if (rules.minEnergy !== null && (row.soundProfile == null || row.soundProfile.energy < rules.minEnergy)) return false;
  if (rules.maxEnergy !== null && (row.soundProfile == null || row.soundProfile.energy > rules.maxEnergy)) return false;
  return rules.addedWithinDays === null || (
    row.addedAt !== null && row.addedAt >= now - rules.addedWithinDays * millisecondsPerDay
  );
}

export function matchLibraryQuery(row: LibraryTrack, query: string) {
  const term = normalized(query);
  return !term || [row.track.title, row.track.artist, row.albumTitle, row.track.filePath ?? ""]
    .some((value) => normalized(value).includes(term));
}

export function duplicateCandidates(rows: LibraryTrack[]) {
  const groups = new Map<string, LibraryTrack[]>();
  for (const row of rows) {
    const title = normalized(row.track.title);
    const artist = normalized(row.track.artist);
    if (!title || !artist || artist === "unknown artist" || !row.track.durationSeconds) continue;
    const key = JSON.stringify([artist, title]);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }

  const duplicates = new Set<EntityId>();
  for (const group of groups.values()) {
    group.sort((left, right) => left.track.durationSeconds! - right.track.durationSeconds!);
    for (let index = 1; index < group.length; index += 1) {
      const left = group[index - 1].track;
      const right = group[index].track;
      if (right.durationSeconds! - left.durationSeconds! <= duplicateDurationTolerance) {
        duplicates.add(left.id);
        duplicates.add(right.id);
      }
    }
  }
  return duplicates;
}

export function visibleLibraryTracks(
  rows: LibraryTrack[],
  rules: SmartRules,
  view: LibraryView,
  query: string,
  now: number,
) {
  const matches = rows.filter((row) => matchSmartRules(row, rules, now) && matchLibraryQuery(row, query));
  switch (view) {
    case "recent":
      return matches.filter((row) => row.addedAt !== null)
        .sort((left, right) => right.addedAt! - left.addedAt!);
    case "history":
      return matches.filter((row) => row.lastPlayedAt !== null)
        .sort((left, right) => right.lastPlayedAt! - left.lastPlayedAt!);
    case "duplicates": {
      const ids = duplicateCandidates(rows);
      return matches.filter(({ track }) => ids.has(track.id))
        .sort((left, right) =>
          left.track.artist.localeCompare(right.track.artist) ||
          left.track.title.localeCompare(right.track.title));
    }
    case "missingMetadata":
      return matches.filter((row) => row.missingMetadata);
    case "missingArtwork":
      return matches.filter((row) => row.missingArtwork);
    case "missingLyrics":
      return matches.filter((row) => row.missingLyrics);
    case "all":
      return matches;
  }
}

export function getMissingPlaylistEntries(playlist: Playlist) {
  const available = new Set(playlist.trackIndexes ?? []);
  let missingIndex = 0;
  return Array.from({ length: playlist.trackCount }, (_, index) => index).flatMap((index) => {
    if (available.has(index)) return [];
    const path = playlist.missingTrackPaths[missingIndex++];
    return path === undefined ? [] : [{ index, path }];
  });
}
