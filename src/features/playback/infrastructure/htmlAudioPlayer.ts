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

  const preparedPath = await backendInvoke<string>("prepare_playback_source", { filePath: track.filePath });
  if (!isCurrent()) return null;
  const mediaSrc = getBackendMediaSrc(preparedPath);
  audio.src = mediaSrc;
  audio.load();
  return track.filePath;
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
