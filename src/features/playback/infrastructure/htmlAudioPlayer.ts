import { backendInvoke, getBackendMediaSrc } from "@/lib/backend";
import { releaseAudioSource } from "@/lib/renderDiagnostics";
import type { Track } from "@/types/audio";
import type { SoundProfile } from "@/features/discovery/mix";

export async function readGaplessTrackAudio(track: Track) {
  const duration = track.durationSeconds;
  if (!duration || duration > 6 * 60) return null;
  const value = await backendInvoke<ArrayBuffer | number[]>("read_gapless_playback_source", { trackId: String(track.id) });
  return value instanceof ArrayBuffer ? value : Uint8Array.from(value).buffer;
}

export async function loadPlaybackGain(track: Track) {
  const { db } = await backendInvoke<SoundProfile>("analyze_sound", { trackId: String(track.id) });
  if (!Number.isFinite(db)) return 1;
  // The native analysis reports RMS in dBFS. Apply attenuation only, so
  // normalization can use the regular media volume path across webviews.
  return 10 ** (Math.min(0, -20 - db) / 20);
}

export async function loadTrackAudioSource(
  audio: HTMLAudioElement,
  track: Track | null,
  isTauriRuntime: boolean,
  isCurrent: () => boolean,
) {
  releaseAudioSource(audio);

  if (!isTauriRuntime || !track?.filePath) return null;

  const mediaSrc = await getTrackMediaSource(track.filePath);
  if (!isCurrent()) return null;
  audio.src = mediaSrc;
  audio.load();
  return track.filePath;
}

export async function getTrackMediaSource(filePath: string) {
  // Only MP4-family files can contain ALAC in the supported library formats.
  // Keep ordinary tracks on the immediate asset path so switching songs does
  // not wait for a native command before playback can begin.
  const preparedPath = /\.(?:m4a|m4b|mp4|alac)$/i.test(filePath)
    ? await backendInvoke<string>("prepare_playback_source", { filePath })
    : filePath;
  return getBackendMediaSrc(preparedPath);
}

export function releaseTrackAudioSource(audio: HTMLAudioElement) {
  releaseAudioSource(audio);
}

export async function playHtmlAudio(audio: HTMLAudioElement) {
  await audio.play();
}

export function pauseHtmlAudio(audio: HTMLAudioElement) {
  audio.pause();
}
