import { expect, test } from "@playwright/test";
import { activeCue, lyricCues } from "../../src/features/discovery/lyrics";
import { defaults, libraryRows, rankTracks, sequence } from "../../src/features/discovery/mix";
import { soundAnalysisPriorityIds } from "../../src/features/discovery/soundAnalysis";

test("orders repeated LRC cues, handles offsets, blank lines and seeking", () => {
  const cues = lyricCues("\uFEFF[ar:Example]\r\n[offset:+100]\r\n[00:03.10][00:01.100]A\n[00:02.1]\n[00:04.10]B");
  expect(cues.map(c => c.startSeconds)).toEqual([1, 2, 3, 4].map(n => expect.closeTo(n, 5)));
  expect([0, 1, 2.1, 3.1, 10, 1.8].map(n => activeCue(cues, n))).toEqual([-1, 0, 1, 2, 3, 0]);
  expect(cues[1].text).toBe("");
  expect(activeCue(lyricCues("A\n\nB"), 10)).toBe(-1);
});

const tracks = ["North","North","West","East"].map((artist, id) => ({
  id, title: String(id), artist, durationSeconds: 180,
}));
const rows = libraryRows([{ id: 0, title:"Example", artist:"Various", year:null, tracks }]);

test("prioritizes the current song and the next four queue entries without duplicates", () => {
  const queue = [1, 2, 3, 4, 5, 6].map((id) => ({ id }));
  expect(soundAnalysisPriorityIds(1, queue, 0)).toEqual(["1", "2", "3", "4", "5"]);
  expect(soundAnalysisPriorityIds(4, queue, 3)).toEqual(["4", "5", "6"]);
  expect(soundAnalysisPriorityIds(9, queue, -1)).toEqual(["9", "1", "2", "3", "4"]);
});

test("sequences radio and mixes without session repeats and honors artist limits and duration", () => {
  const ordered = rankTracks(rows, new Map(), defaults, undefined, [1,0,3,2], new Set([3]));
  expect(sequence(ordered, {...defaults, minutes:5}).map(t => t.id)).toEqual([1,2]);
  expect(sequence(ordered, {...defaults, perArtist:1}).map(t => t.id)).toEqual([1,2]);
  const unlimited = { ...defaults, mode: "sound" as const, minutes: 0, perArtist: 0 };
  expect(sequence([...tracks, tracks[0]], unlimited).map(t => t.id)).toEqual([0, 2, 1, 3]);
  expect(sequence(tracks.slice(0, 2), unlimited, tracks[0]).map(t => t.id)).toEqual([0, 1]);
  const radio = rankTracks(rows, new Map(), {...defaults, mode:"radio"},rows[0], [], new Set([0,2]));
  expect(sequence(radio,{...defaults,mode:"radio"},tracks[0]).map(t => t.id)).toEqual([3,1]);
});

test("matches instrumental profiles and ignores unknown tempos for BPM searches", () => {
  const profiles = new Map([110,null,150,111].map((bpm,id) => [String(id), {id:String(id),bpm,energy:0.4,brightness:0.5,db:-18}]));
  const options = {...defaults, mode:"sound" as const, bpm:112};
  expect(rankTracks(rows, profiles, options, undefined, [], new Set()).map(t => t.id)).toEqual([3,0,2]);
  expect(rankTracks(rows, profiles, {...options,bpm:0}, rows[0], [], new Set([0]))[0].id).toBe(3);
});

test("previews mood choices and starts and stops radio from the sidebar", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("musical.locale","en"));
  await page.goto("/");
  await page.getByRole("button",{name:"Discover music"}).click();
  const modal = page.getByRole("dialog",{name:"Discover music"});
  await modal.getByRole("textbox").fill("Station Lights");
  await modal.getByRole("button",{name:"Find tracks"}).click();
  await expect(modal.getByRole("listitem").first()).toContainText("Station Lights");
  await modal.getByRole("button",{name:"Radio",exact:true}).click();
  await modal.getByRole("button",{name:"Find tracks"}).click();
  await modal.getByRole("button",{name:"Start radio"}).click();
  await expect(modal).toBeHidden();
  await page.getByRole("button",{name:"Radio playing"}).click();
  await modal.getByRole("button",{name:"Stop adding songs"}).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button",{name:"Discover music"})).toBeVisible();
});

test("radio tops up near the tail and never requeues an earlier pick", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("musical.locale", "en"));
  await page.goto("/");
  await page.getByRole("button", {name:"Discover music"}).click();
  const modal = page.getByRole("dialog",{name:"Discover music"});
  await modal.getByRole("button",{name:"Radio", exact:true}).click();
  await modal.getByRole("button",{name:"Find tracks"}).click();
  await modal.getByRole("button",{name:"Start radio"}).click();
  const player = page.getByLabel("Player", {exact:true});
  await player.getByRole("button", {name:"Show or hide queue"}).click();
  const songs = player.locator(".queue-popover-row strong");
  await expect(songs).toHaveCount(9);
  const initial = await songs.allTextContents();
  await player.locator(".queue-popover-row").nth(6).locator(".queue-track-copy").click();
  await expect(songs).toHaveCount(17);
  const extended = await songs.allTextContents();
  expect(extended.slice(0, 9)).toEqual(initial);
  expect(new Set(extended).size).toBe(17);
});
