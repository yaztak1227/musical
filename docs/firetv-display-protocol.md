# Fire TV Display Protocol

## Purpose

This document defines the local protocol between the desktop app and Fire TV player UI. Fire TV owns media playback after the desktop app hands off streamable audio and session state.

## Transport

Primary transport:

```txt
WebSocket
```

Fallback candidates:

- SSE for one-way state updates.
- HTTP polling for minimal compatibility.

The protocol should not depend on Tauri APIs inside the TV UI.

## Session Lifecycle

```txt
created
  -> waiting_for_client
  -> connected
  -> active
  -> stale
  -> closed
```

Rules:

- A display session has a stable `sessionId`.
- Fire TV connects with `sessionId`.
- Desktop sends a full snapshot immediately after connection.
- Incremental updates may follow the snapshot.
- Player messages include streamable `audioUrl` values when Fire TV should play locally.
- If the WebSocket reconnects, desktop sends a fresh snapshot.
- Stale sessions are closed by policy, not by UI assumptions.

## Endpoint Shape

Initial candidate:

```txt
ws://{desktop-host}:{port}/tv/sessions/{sessionId}
```

Development browser route:

```txt
http://localhost:{port}/tv?sessionId={sessionId}
```

When Fire TV opens `/tv` from native Settings after a library selection, the
selected library is passed as a query parameter:

```txt
http://{desktop-host}:1422/tv?libraryId={libraryId}
```

The `/tv` route forwards `libraryId` to `/api/library_snapshot`. The local server
returns the current snapshot only when the id matches the active desktop
library.

## Library Selection

Fire TV native Settings reads the available TV libraries from the same desktop
base URL used for `/tv`:

```txt
GET http://{desktop-host}:1422/api/tv/libraries
```

Response shape:

```ts
type TvLibraryList = {
  libraries: TvLibrarySummary[];
};

type TvLibrarySummary = {
  id: string;
  name: string;
  path: string | null;
  albumCount: number;
  trackCount: number;
};
```

Selection policy:

- Fire TV persists the selected library id locally.
- A saved library is reused only when it still appears in the server response.
- If the saved library is missing, Fire TV keeps Settings visible and waits for
  an explicit user selection.
- The selected library is sent to `/tv` as `libraryId`.

## Message Envelope

```ts
type TvDisplayEnvelope = {
  id: string;
  sessionId: string;
  sentAt: string;
  message: TvDisplayMessage;
};
```

## Message Types

```ts
type TvDisplayMessage =
  | { type: "session_snapshot"; snapshot: TvSessionSnapshot }
  | { type: "session_ready"; sessionId: string }
  | { type: "player_state"; state: TvPlayerState }
  | { type: "lyrics_state"; state: TvLyricsState }
  | { type: "queue_state"; state: TvQueueState }
  | { type: "analysis_packet"; packet: TvAudioAnalysisPacket }
  | { type: "command_result"; result: TvCommandResult }
  | { type: "candidate_prompt"; prompt: TvCandidatePrompt }
  | { type: "session_closed"; reason: string };
```

## Snapshot

```ts
type TvSessionSnapshot = {
  player: TvPlayerState;
  lyrics?: TvLyricsState;
  queue?: TvQueueState;
  analysis?: TvAudioAnalysisPacket;
  activePrompt?: TvCandidatePrompt;
};
```

## Player State

```ts
type TvPlayerState = {
  trackId: string | null;
  title: string;
  artist: string;
  album: string;
  artworkUrl?: string;
  audioUrl?: string;
  isPlaying: boolean;
  durationSeconds: number;
  positionSeconds: number;
  updatedAt: string;
};
```

Clock policy:

- `positionSeconds` is valid at `updatedAt`.
- TV UI may estimate current position while playing.
- Fire TV is the source of truth for local play/pause/seek while it is the active playback target.
- Desktop remains the source of truth for library metadata, queue membership, artwork, lyrics, and stream URL refresh.

## Lyrics State

```ts
type TvLyricsState = {
  trackId: string;
  mode: "plain" | "synced";
  lines: Array<{
    id: string;
    text: string;
    startSeconds?: number;
    endSeconds?: number;
  }>;
  activeLineId?: string;
};
```

## Queue State

```ts
type TvQueueState = {
  currentTrackId: string | null;
  items: Array<{
    trackId: string;
    title: string;
    artist: string;
    album?: string;
    artworkUrl?: string;
    isCurrent: boolean;
  }>;
};
```

## Audio Analysis Packet

```ts
type TvAudioAnalysisPacket = {
  trackId: string;
  frameIntervalMs: number;
  frames: TvAudioAnalysisFrame[];
  isComplete?: boolean;
};

type TvAudioAnalysisFrame = {
  timeMs: number;
  bands: number[];
  peak?: number;
  rms?: number;
};
```

Performance rules:

- Fire TV does not create realtime FFT data from the WebView audio element.
- The app/local backend provides analysis data from the library audio analysis
  cache through `/api/track_analysis_bytes` or an equivalent display
  message.
- Load one compact full-track packet when the current track changes; do not poll
  arbitrary-duration analysis windows.
- Cap visualizer rendering at 30fps by default.
- Drop late frames rather than queueing unbounded work.
- Reset the retained frame buffer on track change or seek jumps.

## Fire TV Native Diagnostics

The native Fire TV shell may send diagnostics to the WebView for debug display.
This is intentionally native-sourced so the value represents the Android app
process more closely than `performance.memory` inside the WebView.

```ts
type FireTvDiagnosticsEvent = CustomEvent<{
  memory?: FireTvMemoryInfo;
}>;

type FireTvMemoryInfo = {
  usedMb: number;
  totalMb: number;
  maxMb: number;
  availableMb?: number;
};
```

Transport:

```ts
window.dispatchEvent(
  new CustomEvent("musical-firetv-diagnostics", { detail })
);
```

Rules:

- Native updates should be low frequency, about every 2-5 seconds.
- The TV UI should show diagnostics only as a small, non-interactive overlay on
  Player.
- If diagnostics are unavailable, the TV UI keeps playback usable and may hide
  the memory strip.

## Command Result

```ts
type TvCommandResult = {
  id: string;
  status: "success" | "error" | "pending";
  title: string;
  detail?: string;
  createdAt: string;
};
```

## Candidate Prompt

```ts
type TvCandidatePrompt = {
  id: string;
  title: string;
  candidates: Array<{
    id: string;
    label: string;
    description?: string;
    shortcutNumber?: number;
  }>;
  expiresAt?: string;
};
```

TV UI returns selection with:

```ts
type TvDisplayClientMessage =
  | { type: "client_ready"; sessionId: string }
  | { type: "player_event"; event: TvPlayerEvent };
```

```ts
type TvPlayerEvent =
  | { type: "play"; trackId: string; positionSeconds: number }
  | { type: "pause"; trackId: string; positionSeconds: number }
  | { type: "seek"; trackId: string; positionSeconds: number }
  | { type: "ended"; trackId: string }
  | { type: "error"; trackId: string; message: string };
```

## Error Policy

- Unknown messages are ignored and logged.
- Invalid session id closes the socket.
- Stale snapshots are ignored if a newer snapshot was already applied.
- Client reconnect always requests a fresh snapshot.

## Playback Handoff and TV Controls

The playback transfer uses the LAN local server alongside the display WebSocket. An active TV polls `POST /api/tv/handoff/poll` with its per-page `televisionId`. The desktop reads active receivers with `GET /api/tv/handoff` and starts a transfer with `POST /api/tv/handoff`. A matching TV receives a transfer ID, current track ID, ordered queue IDs, position in seconds and play state, plus source IDs where available. The TV reports success or failure to `POST /api/tv/handoff/ack`. A successful acknowledgment can pause the desktop if it still plays the same track.

The TV calls `POST /api/tv/handoff/to-desktop` with the same playback fields to transfer to the PC. The server validates the track against the current library and queues a position-aware resume. The TV waits for post-transfer desktop state publication to confirm the track, position and play state before pausing. Offers expire after 15 seconds, and active receivers must have polled within eight seconds.

Both directions include `queueIndex`, the zero-based position of the selected occurrence within `queueTrackIds`. A receiver uses the index when it points to `trackId`; otherwise it falls back to the first matching ID for older senders. The server adjusts the index if unavailable tracks before it are removed from a TV-to-desktop transfer. This keeps a queue such as A → B → A → C on its later A so the next track is C.

`POST /api/tv/favorite` persists the requested favorite flag while preserving rating. `POST /api/tv/mood-mix` accepts `calm`, `upbeat` or `melancholy`, and returns a status and ordered track IDs from the local lyrics recommender.

`/remote` uses the existing remote player state and command API. `/party` reads and appends tracks through `GET /api/party/tracks` and `POST /api/party/add` with `X-Musical-Party-Token`. The desktop alone creates and ends invitations through `/api/party/host`. Guest results project track IDs, titles, artists and album names. The party token stays in the link fragment and is sent as a header for guest API requests.

The desktop can select guest-only access through a local `POST /api/local-dev-access` with `{"enabled":false,"guestOnly":true}`. While an invitation is active, remote clients can load the party page and its assets and use the two token-protected party endpoints. TV, WebSocket, media and general player access remain closed. Restarting the host returns guest-only access to private mode.

The TV snapshot and `GET` or `POST /api/track_lyrics` prefer the original LRC with timestamps for synchronized display and fall back to the stored lyrics. The HTTP response preserves the original timestamps. The WebSocket snapshot supplies `mode: "synced"` and sorted lines with `startSeconds` after applying the LRC offset. Switching away from LAN blocks new TV connections and closes existing remote display sockets at their next frame or timeout.
