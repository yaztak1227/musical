import { getTrackDurationSeconds } from "../../lib/formatUtils";
import type { Album, EntityId, Track } from "@/types/audio";

export type SoundProfile = { id: string; brightness: number; energy: number; db: number; bpm: number | null };
export type Direction = "similar" | "brighter" | "darker";
export type Mode = "mood" | "sound" | "radio";
export type MixOptions = {
  mode: Mode;
  prompt: string;
  strength: "subtle" | "balanced" | "strong";
  direction: Direction;
  minutes: number;
  perArtist: number;
  rating: number;
  source: string;
  bpm: number;
  brightness: number;
  energy: number;
};
export const defaults: MixOptions = {
  mode: "mood", prompt: "", strength: "balanced", direction: "similar",
  minutes: 60, perArtist: 2, rating: 0, source: "", bpm: 0, brightness: -1, energy: -1,
};
export function libraryRows(albums: Album[]) {
  return albums.flatMap(album => album.tracks.map(track => ({ track, album })));
}
type Row = ReturnType<typeof libraryRows>[number];
const artistKey = (track: Track) => track.artist.normalize("NFKC").trim().toLowerCase();

export function sequence(tracks: Track[], options: MixOptions, previous?: Track) {
  const counts = new Map<string, number>();
  const seen = new Set<EntityId>();
  const result: Track[] = [];
  // Defer consecutive tracks by a single artist. Each candidate is read at most
  // twice even for unlimited mixes from a large library.
  const deferred: Track[] = [];
  let head = 0;
  let index = 0;
  let seconds = 0;
  let last = previous && artistKey(previous);
  while (index < tracks.length || head < deferred.length) {
    let chosen: Track;
    if (head < deferred.length && (index === tracks.length || artistKey(deferred[head]) !== last)) {
      chosen = deferred[head++];
    } else {
      chosen = tracks[index++];
      if (seen.has(chosen.id)) continue;
      seen.add(chosen.id);
      const artist = artistKey(chosen);
      const count = counts.get(artist) ?? 0;
      if (options.perArtist && count >= options.perArtist) continue;
      counts.set(artist, count + 1);
      if (artist === last) {
        deferred.push(chosen);
        continue;
      }
    }
    last = artistKey(chosen);
    seconds += getTrackDurationSeconds(chosen);
    result.push(chosen);
    if (options.mode === "radio" ? result.length === 8 : options.minutes && seconds >= options.minutes * 60) break;
  }
  return result;
}

export function rankTracks(
  rows: Row[], profiles: Map<string, SoundProfile>, options: MixOptions,
  seed: Row | undefined, semantic: EntityId[], excluded: Set<EntityId>,
) {
  const reference = seed && profiles.get(String(seed.track.id));
  const order = new Map(semantic.map((id, i) => [String(id), i]));
  const direction = options.mode !== "radio" ? 0 : options.direction === "brighter" ? 1 : options.direction === "darker" ? -1 : 0;
  const result: { track: Track; distance: number }[] = [];
  for (const { track, album } of rows) {
    if (excluded.has(track.id)) continue;
    const p = profiles.get(String(track.id));
    const rank = order.get(String(track.id));
    if (options.mode === "mood") {
      if (rank !== undefined) result.push({ track, distance: rank });
      continue;
    }
    if (options.mode === "sound" && (!p || (options.bpm && !p.bpm))) continue;
    const sameGenre = seed?.album.genre && seed.album.genre === album.genre;
    const sameArtist = seed && artistKey(seed.track) === artistKey(track);
    let distance = sameGenre || sameArtist ? 0.45 : 0.8;
    if (p) {
      const radio = options.mode === "radio" || Boolean(reference && options.mode === "sound" && !options.bpm && options.energy < 0 && options.brightness < 0);
      const targetBrightness = radio ? (reference?.brightness ?? 0.4) + direction * 0.18 : options.brightness;
      const targetEnergy = radio ? (reference?.energy ?? 0.6) + direction * 0.15 : options.energy;
      const bpm = radio ? reference?.bpm : options.bpm;
      const differences = [];
      if (targetBrightness >= 0 || radio) differences.push(Math.abs(p.brightness - targetBrightness));
      if (targetEnergy >= 0 || radio) differences.push(Math.abs(p.energy - targetEnergy));
      if (bpm) differences.push(p.bpm ? Math.min(1, Math.abs(bpm - p.bpm) / 70) : 0.5);
      if (radio && reference) differences.push(Math.abs(p.db - reference.db) / 50);
      if (differences.length) distance = differences.reduce((a, b) => a + b, 0) / differences.length;
    }
    if (options.mode === "radio" && semantic.length) {
      distance = distance * 0.4 + (rank === undefined ? 1 : rank / semantic.length) * 0.6;
    }
    result.push({ track, distance });
  }
  return result.sort((a, b) => a.distance - b.distance).map(r => r.track);
}
