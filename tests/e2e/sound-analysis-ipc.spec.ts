import { expect, test } from "@playwright/test";

type AnalysisRequest = {
  libraryPath: string;
  action: "sync" | "refresh" | "start" | "stop";
  priorityIds: string[];
  playing: boolean;
  buffering: boolean;
};

type TestIpc = {
  commands: AnalysisRequest[];
  profileReads: number;
  emit: (event: string, payload: unknown) => void;
};

test("Discovery syncs priorities, controls the scheduler, and applies profile events incrementally", async ({ page }) => {
  await page.addInitScript(() => {
    let callbackId = 0;
    let profileReads = 0;
    const callbacks = new Map<number, (event: unknown) => void>();
    const listeners = new Map<string, Set<number>>();
    const commands: AnalysisRequest[] = [];
    const status = {
      libraryPath: "/test/music", running: false, paused: false,
      completed: 0, total: 3, failed: 0,
    };
    const api: TestIpc = {
      commands,
      get profileReads() { return profileReads; },
      emit(event, payload) {
        for (const id of listeners.get(event) ?? []) callbacks.get(id)?.({ event, payload, id });
      },
    };
    Object.assign(window, {
      __soundIpc: api,
      __TAURI_INTERNALS__: {
        transformCallback(callback: (event: unknown) => void) {
          const id = ++callbackId;
          callbacks.set(id, callback);
          return id;
        },
        unregisterCallback(id: number) { callbacks.delete(id); },
        async invoke(command: string, args?: Record<string, unknown>) {
          if (command === "plugin:event|listen") {
            const event = args?.event as string;
            const id = args?.handler as number;
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(id);
            return id;
          }
          if (command === "plugin:event|unlisten") {
            listeners.get(args?.event as string)?.delete(args?.eventId as number);
            return;
          }
          if (command === "sound_profiles") {
            profileReads++;
            return [];
          }
          if (command === "configure_sound_analysis") {
            const request = args?.request as AnalysisRequest;
            commands.push(request);
            if (request.action === "start") {
              status.running = true;
              status.paused = false;
            } else if (request.action === "stop") {
              status.running = false;
              status.paused = true;
            }
            return { ...status };
          }
          throw new Error(`Unexpected IPC command: ${command}`);
        },
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener(event: string, id: number) { listeners.get(event)?.delete(id); },
      },
    });
  });
  await page.route("**/src/main.tsx*", (route) => route.fulfill({
    contentType: "application/javascript",
    body: 'import "/tests/e2e/fixtures/soundAnalysisHarness.tsx";',
  }));
  await page.goto("/");

  const ipc = () => page.evaluate(() => (window as unknown as { __soundIpc: TestIpc }).__soundIpc);
  await expect.poll(async () => (await ipc()).commands[0]).toEqual({
    libraryPath: "/test/music", action: "sync", priorityIds: ["one", "two", "three"],
    playing: false, buffering: false,
  });

  await page.getByRole("button", { name: "Discover music" }).click();
  const dialog = page.getByRole("dialog", { name: "Discover music" });
  await expect.poll(async () => (await ipc()).profileReads).toBe(1);

  await dialog.getByRole("button", { name: "Analyze audio" }).click();
  await expect(dialog.getByRole("button", { name: "Stop analysis" })).toBeVisible();
  await expect.poll(async () => (await ipc()).commands.at(-1)?.action).toBe("start");

  await dialog.getByRole("button", { name: "Stop analysis" }).click();
  await expect(dialog.getByRole("button", { name: "Resume analysis" })).toBeVisible();
  await expect.poll(async () => (await ipc()).commands.at(-1)?.action).toBe("stop");
  await page.evaluate(() => (window as unknown as { __soundIpc: TestIpc }).__soundIpc.emit(
    "musical-sound-analysis-status",
    { libraryPath: "/test/music", running: true, paused: false, completed: 0, total: 3, failed: 0 },
  ));
  await expect(dialog.getByRole("button", { name: "Resume analysis" })).toBeVisible();

  await dialog.getByRole("button", { name: "Resume analysis" }).click();
  await expect(dialog.getByRole("button", { name: "Stop analysis" })).toBeVisible();
  await expect.poll(async () => (await ipc()).commands.at(-1)?.action).toBe("start");

  await dialog.getByRole("button", { name: "Sound", exact: true }).click();
  await dialog.getByRole("combobox", { name: /^Tone/ }).selectOption("0.12");
  await expect(dialog.getByRole("button", { name: "Find tracks" })).toBeDisabled();
  const profile = { id: "two", bpm: 108, brightness: 0.2, energy: 0.4, db: -18 };
  await page.evaluate((updated) => {
    const ipc = (window as unknown as { __soundIpc: TestIpc }).__soundIpc;
    ipc.emit("musical-sound-profile-updated", { libraryPath: "/other/music", profile: updated });
  }, profile);
  await expect(dialog.getByRole("button", { name: "Find tracks" })).toBeDisabled();
  await page.evaluate((updated) => {
    const ipc = (window as unknown as { __soundIpc: TestIpc }).__soundIpc;
    ipc.emit("musical-sound-profile-updated", { libraryPath: "/test/music", profile: updated });
  }, profile);
  await expect(dialog.getByRole("button", { name: "Find tracks" })).toBeEnabled();
  await dialog.getByRole("button", { name: "Find tracks" }).click();
  await expect(dialog.getByRole("listitem")).toContainText("Second song");
  expect((await ipc()).profileReads).toBe(1);
});
