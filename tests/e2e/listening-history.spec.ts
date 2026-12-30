import { expect, test } from "@playwright/test";
import { emptySmartRules, makeLibraryTracks, visibleLibraryTracks } from "../../src/features/library/domain/libraryManagement";
import { advanceListeningEpisode, emptyListeningEpisode } from "../../src/features/playback/domain/listeningEpisode";

const now = Date.UTC(2026, 11, 29);
const albums = [{
  id: "album", title: "Night", artist: "Artist", year: 2020,
  tracks: [
    { id: "heard", title: "Heard", artist: "Artist", durationSeconds: 180, isFavorite: true },
    { id: "old", title: "Old", artist: "Artist", durationSeconds: 180, isFavorite: true },
    { id: "new", title: "New", artist: "Artist", durationSeconds: 180, isFavorite: true },
  ],
}];
const rows = makeLibraryTracks(albums, {}, [], {
  enabled: true,
  stats: {
    heard: { playCount: 2, lastPlayedAt: now - 1_000 },
    old: { playCount: 1, lastPlayedAt: now - 40 * 86_400_000 },
  },
}, new Map([
  ["heard", { id: "heard", bpm: 110, brightness: 0.4, energy: 0.6, db: -12 }],
  ["old", { id: "old", bpm: null, brightness: 0.3, energy: 0.2, db: -20 }],
]));
const ids = (filtered: typeof rows) => filtered.map((row) => row.track.id);

test("combines favorite, tempo, energy and listening rules", () => {
  const rules = { ...emptySmartRules, favoritesOnly: true, minBpm: 100, maxBpm: 120, minEnergy: 0.5, maxEnergy: 0.7 };
  expect(ids(visibleLibraryTracks(rows, rules, "all", "", now))).toEqual(["heard"]);
  expect(ids(visibleLibraryTracks(rows, { ...emptySmartRules, playbackStatus: "unplayed" }, "all", "", now))).toEqual(["new"]);
  expect(ids(visibleLibraryTracks(rows, { ...emptySmartRules, playbackStatus: "notWithin30Days" }, "all", "", now))).toEqual(["old", "new"]);
  expect(ids(visibleLibraryTracks(rows, { ...emptySmartRules, analysisStatus: "unanalyzed" }, "all", "", now))).toEqual(["new"]);
  expect(ids(visibleLibraryTracks(rows, emptySmartRules, "history", "", now))).toEqual(["heard", "old"]);
});

test("one episode counts after actual progress, not a seek or pause", () => {
  let episode = emptyListeningEpisode();
  const tick = (position: number, time: number, playing = true) => {
    const result = advanceListeningEpisode(episode, position, time, playing);
    episode = result.episode;
    return result.shouldRecord;
  };
  expect(tick(0, 0)).toBe(false);
  expect(tick(90, 500)).toBe(false); // forward seek
  expect(tick(90.5, 1_000)).toBe(false);
  expect(tick(91, 1_500)).toBe(true);
  expect(tick(20, 2_000)).toBe(false); // backward seek
  expect(tick(20.5, 2_500)).toBe(false);
  expect(tick(20.5, 3_000, false)).toBe(false);
  expect(tick(21, 3_500)).toBe(false);

  episode = emptyListeningEpisode(); // explicit next playback of the same track
  expect(tick(0, 4_000)).toBe(false);
  expect(tick(0.5, 4_500)).toBe(false);
  expect(tick(1.1, 5_000)).toBe(true);

  episode = emptyListeningEpisode();
  expect(tick(0, 10_000)).toBe(false);
  expect(tick(20, 30_000)).toBe(true); // background timers can be delayed
});

test("library controls show history and distinguish unanalyzed tracks", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("musical.locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Library tools" }).click();
  const dialog = page.getByRole("dialog", { name: "Library tools" });

  await dialog.getByLabel("Sound analysis").selectOption("analyzed");
  await expect(dialog.getByText("No tracks match.")).toBeVisible();
  await dialog.getByLabel("Sound analysis").selectOption("unanalyzed");
  await expect(dialog.getByRole("listitem").first()).toContainText("Not analyzed");

  await dialog.getByLabel("View").selectOption("history");
  await expect(dialog.getByLabel("Played on")).toBeVisible();
  await expect(dialog.getByText("No tracks match.")).toBeVisible();
});
