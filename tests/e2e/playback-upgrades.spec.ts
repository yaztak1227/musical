import { expect, test, type Page } from "@playwright/test";
import { GaplessAudioPlayer } from "../../src/features/playback/infrastructure/gaplessAudioPlayer";
import { getActiveQueueIndex, getToggledQueueTracks } from "../../src/features/playback/domain/playbackQueue";

test("selects the later duplicate in a playlist and keeps its next track", () => {
  const tracks = ["A", "B", "A", "C"].map((id) => ({ id, title: id, artist: "Artist" }));
  const queue = getToggledQueueTracks(tracks, false, tracks[2], 2);
  const selected = getActiveQueueIndex(queue.map((track) => track.id), "A", 2);
  expect(selected).toBe(2);
  expect(queue[selected + 1].id).toBe("C");
});

test("saves the current queue as an ordered playlist with duplicates", async ({ page }) => {
  await openMockPlayer(page);
  const player = page.getByLabel("Player", { exact: true });
  await page.getByRole("button", { name: "Actions for Station Lights", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to queue", exact: true }).click();
  await player.getByRole("button", { name: "Show or hide queue" }).click();
  const queueTitles = player.locator(".queue-popover-row strong");
  await expect(queueTitles).toHaveText(["Station Lights", "Last Train Home", "Blue Platform", "Station Lights"]);
  await player.locator(".queue-popover-row").last().getByRole("button", { name: "Move Station Lights up" }).click();
  await expect(queueTitles).toHaveText(["Station Lights", "Last Train Home", "Station Lights", "Blue Platform"]);
  await player.getByRole("textbox", { name: "Name for saved queue" }).fill("Queue copy");
  await player.getByRole("button", { name: "Save queue" }).click();
  await expect(player).toContainText("Playlist saved.");
  await expect(player).toContainText("Station Lights");
  await player.getByRole("button", { name: "Show or hide queue" }).click();

  await page.getByRole("tab", { name: "Playlists" }).click();
  await page.locator(".playlist-card").filter({ hasText: "Queue copy" }).click();
  const saved = page.getByRole("region", { name: "Selected playlist" });
  await expect(saved.locator(".track-list-row .track-name")).toHaveText([
    "Station Lights", "Last Train Home", "Station Lights", "Blue Platform",
  ]);
  const laterOccurrence = saved.locator(".track-list-row").nth(2);
  await laterOccurrence.hover();
  await laterOccurrence.getByRole("button", { name: "Play Station Lights" }).click();
  await expect(saved.locator(".track-list-row").nth(2)).toHaveClass(/active-track-row/);
  await expect(saved.locator(".track-list-row").first()).not.toHaveClass(/active-track-row/);
  await player.getByRole("button", { name: "Next" }).click();
  await expect(player.locator(".player-track-copy strong")).toHaveText("Blue Platform");
});

async function openMockPlayer(page: Page) {
  await page.addInitScript(() => localStorage.setItem("musical.locale", "en"));
  await page.goto("/");
}

test("edits the queue and restores the chosen duplicate occurrence paused", async ({ page }) => {
  await openMockPlayer(page);
  const player = page.getByLabel("Player", { exact: true });
  const queueButton = player.getByRole("button", { name: "Show or hide queue" });
  const queueRows = player.locator(".queue-popover-row");

  await page.getByRole("button", { name: "Actions for Blue Platform", exact: true }).click();
  await page.getByRole("menuitem", { name: "Play next", exact: true }).click();
  await page.getByRole("button", { name: "Actions for Station Lights", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add to queue", exact: true }).click();
  await queueButton.click();

  await expect(queueRows.locator("strong")).toHaveText([
    "Station Lights", "Blue Platform", "Last Train Home", "Blue Platform", "Station Lights",
  ]);
  await queueRows.nth(2).getByRole("button", { name: "Move Last Train Home up" }).click();
  await queueRows.nth(3).getByRole("button", { name: "Remove Blue Platform from queue" }).click();
  await queueRows.nth(3).getByRole("button", { name: /Station Lights/ }).first().click();
  await player.getByRole("button", { name: "Pause", exact: true }).click();
  const seek = player.getByRole("slider").first();
  await seek.press("Home");
  await seek.press("ArrowUp");
  await seek.press("ArrowUp");
  await expect.poll(() => page.evaluate(() => {
    const session = JSON.parse(localStorage.getItem("musical.playbackSession") ?? "{}");
    return { index: session.currentIndex, position: session.position, ids: session.queueTrackIds };
  })).toEqual({ index: 3, position: 2, ids: [101, 102, 103, 101] });

  await page.reload();
  await expect(player.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect(seek).toHaveAttribute("aria-valuenow", "2");
  await queueButton.click();
  await expect(queueRows.nth(3)).toHaveClass(/current/);
  await expect(queueRows.nth(0)).not.toHaveClass(/current/);
});

test("skips failed playback and stops after the last available queue entry", async ({ page }) => {
  await openMockPlayer(page);
  const player = page.getByLabel("Player", { exact: true });
  await player.getByRole("button", { name: "Play", exact: true }).click();
  const fail = () => page.locator("audio").evaluate((audio) => {
    audio.setAttribute("src", "data:audio/wav;base64,");
    audio.dispatchEvent(new Event("error"));
    audio.removeAttribute("src");
  });
  await fail();
  await expect(player).toContainText("Last Train Home");
  await fail();
  await expect(player).toContainText("Blue Platform");
  await fail();
  await expect(player.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect(player.getByRole("alert")).toBeVisible();
});

test("stops at the album boundary even if the queue repeats", async ({ page }) => {
  await openMockPlayer(page);
  const player = page.getByLabel("Player", { exact: true });
  await player.getByRole("button", { name: "Repeat off", exact: true }).click();
  await player.getByRole("button", { name: "Show or hide queue" }).click();
  await player.locator(".queue-popover-row").last().getByRole("button", { name: /Blue Platform/ }).first().click();
  await expect(player.locator(".player-track-copy strong")).toHaveText("Blue Platform");
  await player.getByText("Playback settings", { exact: true }).click();
  await player.getByLabel("Sleep timer").selectOption("album");
  await expect(player.getByLabel("Sleep timer")).toHaveValue("album");
  await page.locator("audio").evaluate((audio) => audio.dispatchEvent(new Event("ended")));
  await expect(player.locator(".player-track-copy strong")).toHaveText("Blue Platform");
  await expect(player.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect(player.getByLabel("Sleep timer")).toHaveValue("");
});

test("schedules consecutive decoded buffers at one audio-clock boundary", () => {
  const times: Array<{ startsAt: number; offset: number }> = [];
  const gain = () => ({ gain: { value: 1, setValueAtTime() {} }, connect() {} });
  const endedHandlers: Array<() => void> = [];
  const clock = {
    currentTime: 10.5,
    state: "running",
    createGain: gain,
    createBufferSource() {
      return {
        connect() {},
        disconnect() {},
        stop() {},
        onended: null as (() => void) | null,
        start(startsAt: number, offset: number) {
          times.push({ startsAt, offset });
          endedHandlers.push(() => this.onended?.());
        },
      };
    },
  };
  const player = new GaplessAudioPlayer(clock as unknown as AudioContext);
  const first = { path: "first", buffer: { duration: 1.125 } as AudioBuffer };
  const second = { path: "second", buffer: { duration: 2.25 } as AudioBuffer };
  let ended = 0;
  player.start(first, 0.25, 1, () => { ended += 1; });
  player.scheduleNext(second, 0.5);

  expect(times).toEqual([{ startsAt: 10.5, offset: 0.25 }, { startsAt: 11.375, offset: 0 }]);
  clock.currentTime = 11.5;
  endedHandlers[0]();
  expect(ended).toBe(1);
  expect(player.position("second")).toBe(0.125);
});
