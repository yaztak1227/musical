import { backendInvoke, getBackendMediaSrc } from "@/lib/backend";
import { releaseAudioSource } from "@/lib/renderDiagnostics";
import type { Track } from "@/types/audio";

export async function loadTrackAudioSource(
  audio: HTMLAudioElement,
  track: Track | null,
  isTauriRuntime: boolean,
  isCurrent: () => boolean,
) {
  releaseAudioSource(audio);

  if (!isTauriRuntime || !track?.filePath) return null;

  // Only MP4-family files can contain ALAC in the supported library formats.
  // Keep ordinary tracks on the immediate asset path so switching songs does
  // not wait for a native command before playback can begin.
  const preparedPath = /\.(?:m4a|m4b|mp4|alac)$/i.test(track.filePath)
    ? await backendInvoke<string>("prepare_playback_source", { filePath: track.filePath })
    : track.filePath;
  if (!isCurrent()) return null;
  const mediaSrc = getBackendMediaSrc(preparedPath);
  audio.src = mediaSrc;
  audio.load();
  return track.filePath;
}

export function isPlaybackAbortError(error: unknown) {
  return error !== null && typeof error === "object" && "name" in error && error.name === "AbortError";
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
