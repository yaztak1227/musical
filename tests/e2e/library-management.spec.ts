import { expect, test } from "@playwright/test";
import {
  emptySmartRules,
  getMissingPlaylistEntries,
  makeLibraryTracks,
  visibleLibraryTracks,
} from "../../src/features/library/domain/libraryManagement";

const now = Date.UTC(2026, 11, 1);
const albums = [{
  id: "album",
  title: "Example album",
  artist: "Example artist",
  year: 1985,
  tracks: [
    { id: "first", title: "Night Walk", artist: "Example artist", durationSeconds: 120, isFavorite: true, rating: 4 },
    { id: "copy", title: "night walk", artist: "Example artist", durationSeconds: 122, rating: 5 },
    { id: "version", title: "Night Walk", artist: "Example artist", durationSeconds: 126, isFavorite: true, rating: 3 },
    { id: "another", title: "Next track", artist: "Example artist", durationSeconds: 200 },
  ],
}];
const catalog = {
  first: { addedAt: now - 100, year: 1980, genre: "Jazz", missingCoreTags: false },
  copy: { addedAt: now - 300, year: 1981, genre: "Jazz", missingCoreTags: false },
  version: { addedAt: null, year: 1992, genre: "Pop", missingCoreTags: false },
};
const tracks = makeLibraryTracks(albums, catalog, ["first"]);
const ids = (rows: typeof tracks) => rows.map(({ track }) => track.id);

test("combines smart rules and keeps duplicate and recent views distinct", () => {
  const rules = {
    ...emptySmartRules, artist: "Example artist", genre: "Jazz", favoritesOnly: true,
    minimumRating: 4, decade: 1980, addedWithinDays: 7,
  };
  expect(ids(visibleLibraryTracks(tracks, rules, "all", "", now))).toEqual(["first"]);
  expect(ids(visibleLibraryTracks(tracks, emptySmartRules, "recent", "", now))).toEqual(["first", "copy"]);
  expect(new Set(ids(visibleLibraryTracks(tracks, emptySmartRules, "duplicates", "", now)))).toEqual(new Set(["first", "copy"]));
  expect(ids(visibleLibraryTracks(tracks, emptySmartRules, "missingLyrics", "", now))).toEqual(["copy", "version", "another"]);
  expect(ids(visibleLibraryTracks(tracks, emptySmartRules, "missingMetadata", "", now))).toEqual(["another"]);
});

test("finds missing playlist entries at the original positions", () => {
  expect(getMissingPlaylistEntries({
    id: "mix", name: "Mix", filePath: "/music/mix.mplaylist", trackCount: 4,
    tracks: [albums[0].tracks[0], albums[0].tracks[2]], trackIndexes: [1, 3],
    missingTrackPaths: ["missing.mp3", "missing.mp3"],
  })).toEqual([{ index: 0, path: "missing.mp3" }, { index: 2, path: "missing.mp3" }]);
});

test("filters the mock library through its sidebar tools", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("musical.locale", "en"));
  await page.goto("/");
  await page.getByRole("button", { name: "Library tools" }).click();

  const dialog = page.getByRole("dialog", { name: "Library tools" });
  await dialog.getByLabel("Search tracks").fill("Station Lights");
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await expect(dialog.getByRole("listitem")).toContainText("Station Lights");
  await expect(dialog.getByRole("button", { name: "Play results" })).toBeEnabled();

  await dialog.getByLabel("View").selectOption("missingLyrics");
  await expect(dialog.getByText("No tracks match.")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Play results" })).toBeDisabled();

  await dialog.getByRole("button", { name: "Files and backups" }).click();
  await expect(dialog.getByRole("button", { name: "Import M3U or M3U8" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
