import { expect, test } from "@playwright/test";
import type { RemotePlayerState } from "../../src/lib/backend";
import type { LibrarySnapshot } from "../../src/types/audio";

const firstTrack = { id: "track-one", title: "Morning Walk", artist: "Test Artist", durationSeconds: 180 };
const secondTrack = { id: "track-two", title: "By the River", artist: "Test Artist", durationSeconds: 214 };
const snapshot: LibrarySnapshot = {
  albums: [{ id: "album", title: "Test Album", artist: "Test Artist", year: null, tracks: [firstTrack, secondTrack] }],
  lastScanPath: null,
  databasePath: "test.db",
  playlists: [],
};

const remoteState: RemotePlayerState = {
  selectedAlbumId: "album",
  playbackAlbumId: "album",
  playbackPlaylistId: null,
  currentTrackId: firstTrack.id,
  queueTrackIds: [firstTrack.id, secondTrack.id],
  isPlaying: true,
  isShuffle: false,
  repeatMode: "off",
  currentTime: 42.5,
  volume: 0.6,
};

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "language", { value: "en-US" });
    Object.defineProperty(navigator, "languages", { value: ["en-US"] });
  });
});

test("phone remote exposes playback controls and queue at phone width", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 710 });
  await page.route("**/api/player_state", (route) => route.fulfill({ json: remoteState }));
  await page.route("**/api/library_snapshot", (route) => route.fulfill({ json: snapshot }));
  await page.route("**/api/player_command", (route) => route.fulfill({ json: { id: 1 } }));
  await page.goto("/remote");
  await expect(page.getByRole("heading", { name: "Morning Walk" })).toBeVisible();
  await page.getByText("Up next", { exact: true }).click();
  await expect(page.getByText("By the River")).toBeVisible();
  const command = page.waitForRequest((request) => request.url().endsWith("/api/player_command"));
  await page.getByRole("button", { name: "Pause" }).click();
  expect((await command).postDataJSON()).toEqual({ commandType: "pause" });
});

test("party guests append successfully without receiving player controls", async ({ page }) => {
  const token = "a".repeat(32);
  await page.route("**/api/party/tracks?*", (route) => {
    expect(route.request().headers()["x-musical-party-token"]).toBe(token);
    return route.fulfill({ json: { tracks: [{ ...firstTrack, album: "Test Album" }] } });
  });
  await page.route("**/api/party/add", (route) => {
    expect(route.request().headers()["x-musical-party-token"]).toBe(token);
    expect(route.request().postDataJSON()).toMatchObject({ trackId: firstTrack.id });
    return route.fulfill({ json: { added: true } });
  });
  await page.goto(`/party#${token}`);
  await expect(page.getByRole("heading", { name: "Party mode" })).toBeVisible();
  await page.getByRole("button", { name: "Add Morning Walk to the queue" }).click();
  await expect(page.getByRole("status")).toHaveText("Added Morning Walk to the queue.");
  await expect(page.getByRole("button", { name: "Pause" })).toHaveCount(0);
});

test("Fire TV D-pad reaches favorites and opens the Mood Mix choices", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route("**/api/track_lyrics?*", (route) => route.fulfill({ json: null }));
  await page.route("**/api/track_analysis*", (route) => route.fulfill({ status: 404 }));
  await page.route("**/api/media?*", (route) => route.fulfill({ status: 404 }));
  await page.goto("/tv?mockData=true");
  const favorite = page.getByRole("button", { name: "Favorite" });
  await expect(favorite).toBeEnabled();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(favorite).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  const moodPicker = page.getByRole("dialog", { name: "Mood Mix" });
  await expect(moodPicker.getByRole("button", { name: "Calm" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(moodPicker).toHaveCount(0);

  await page.evaluate(() => window.dispatchEvent(new CustomEvent("musical-firetv-tab", { detail: { tab: "albums" } })));
  await expect(page.locator(".tv-album-rail").getByRole("button", { name: /Road Set/ }).first()).toBeVisible();
});
