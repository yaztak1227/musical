import { createRoot } from "react-dom/client";
import { Discovery } from "../../../src/features/discovery/Discovery";
import { translate } from "../../../src/i18n";
import type { AppController } from "../../../src/app/hooks/useAppController";
import type { TFunction } from "../../../src/types/app";

const tracks = [
  { id: "one", title: "First song", artist: "Test artist", durationSeconds: 120 },
  { id: "two", title: "Second song", artist: "Test artist", durationSeconds: 120 },
  { id: "three", title: "Third song", artist: "Another artist", durationSeconds: 120 },
];
const albums = [{ id: "album", title: "Test album", artist: "Test artist", year: 2020, tracks }];
const t: TFunction = (key, values) => translate("en", key, values);

const controller = {
  albums,
  analysisLibraryPath: "/test/music",
  libraryRevision: 1,
  audioRef: { current: null },
  primaryAudioRef: { current: null },
  secondaryAudioRef: { current: null },
  currentTrack: tracks[0],
  currentTrackIndex: 0,
  enqueueTrackIds: () => {},
  isMockDataRuntime: false,
  isPlaying: false,
  isTauriRuntime: true,
  playTrackIds: () => {},
  playlists: [],
  queue: tracks,
  repeatMode: "off",
  saveTrackIdsAsPlaylist: async () => true,
  t,
} as unknown as AppController;

createRoot(document.getElementById("root")!).render(<Discovery controller={controller} />);
