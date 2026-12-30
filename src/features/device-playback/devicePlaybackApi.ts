import { localApiRequest } from "../../lib/backend";

export type PlaybackTransfer = {
  albumId: string | null;
  playing: boolean;
  playlistId: string | null;
  queueTrackIds: string[];
  queueIndex?: number | null;
  time: number;
  trackId: string;
};

export type HandoffOffer = {
  id: string;
  playback: PlaybackTransfer;
};

export type HandoffTargetStatus = {
  outgoing: { id: string; status: "pending" | "completed" | "failed" | "expired" } | null;
  televisions: string[];
};

export type TvHandoffStatus = {
  offer: HandoffOffer | null;
  toDesktop: { id: string; status: "pending" | "completed" | "expired" } | null;
};

export type TvMood = "calm" | "upbeat" | "melancholy";

export type PartyTrack = {
  album: string;
  artist: string;
  id: string;
  title: string;
};

export function createDeviceKey() {
  const bytes = window.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

export function postDeviceRequest<T>(path: string, body: Record<string, unknown>, headers?: HeadersInit) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("Content-Type", "application/json");
  return localApiRequest<T>(path, {
    body: JSON.stringify(body),
    headers: requestHeaders,
    method: "POST",
  });
}

export function getTvHandoffTargets() {
  return localApiRequest<HandoffTargetStatus>("/api/tv/handoff");
}

export function getPartyHost() {
  return localApiRequest<{ token: string | null }>("/api/party/host");
}

export function getPartyTracks(token: string, search: string, signal: AbortSignal) {
  return localApiRequest<{ tracks: PartyTrack[] }>(
    `/api/party/tracks?${new URLSearchParams({ q: search }).toString()}`,
    { headers: { "X-Musical-Party-Token": token }, signal },
  );
}

export function addPartyTrack(token: string, trackId: string, requestId: string) {
  return postDeviceRequest<{ added: boolean }>("/api/party/add", { requestId, trackId }, { "X-Musical-Party-Token": token });
}
