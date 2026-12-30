import { expect, test } from "@playwright/test";

test("guest mode offers a temporary party without turning on full LAN access", async ({ page }) => {
  const savedModes: string[] = [];
  const access: { enabled: boolean; guestOnly: boolean }[] = [];
  let token: string | null = null;
  // Mock mode normally hides the desktop-only connection panel.
  await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {} }));
  await page.route("**/src/main.tsx*", route => route.fulfill({
    contentType: "application/javascript",
    body: 'import "/tests/e2e/fixtures/guestSettings.tsx";',
  }));
  await page.route("**/api/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const body = request.method() === "POST" ? request.postDataJSON() : null;
    if (path === "/api/app-preferences") {
      if (body?.remoteAccessMode) savedModes.push(body.remoteAccessMode);
      return route.fulfill({ json: { remoteAccessMode: "off", sidebarCollapsed: false } });
    }
    if (path === "/api/local-dev-access") {
      if (body) access.push(body);
      const guestOnly = body?.guestOnly ?? false;
      return route.fulfill({ json: {
        available: guestOnly, enabled: false, guestOnly, host: "192.168.1.3",
        port: 1422, url: guestOnly ? "http://192.168.1.3:1422/" : null,
      } });
    }
    if (path === "/api/party/host") {
      if (body) token = body.token;
      return route.fulfill({ json: { token } });
    }
    return route.fulfill({ json: { enabled: false, isStarting: false, url: null } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Guests", exact: true }).click();
  await page.getByRole("button", { name: "Start party mode" }).click();
  const invite = page.getByRole("link", { name: "Open party invitation" });
  await expect(invite).toHaveAttribute("href", /^http:\/\/192\.168\.1\.3:1422\/party#[\da-f]{32}$/);
  await expect(page.getByText("Phone remote", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Open LAN URL", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Continue on Fire TV", { exact: true })).toHaveCount(0);
  expect(savedModes.at(-1)).toBe("off");
  expect(access.at(-1)).toEqual({ enabled: false, guestOnly: true });
  expect(access.some(value => value.enabled)).toBe(false);
  await page.getByRole("button", { name: "End party mode" }).click();
  await expect(invite).toHaveCount(0);
  expect(token).toBeNull();
  await page.getByRole("button", { name: "Private", exact: true }).click();
  await expect(page.getByRole("button", { name: "Start party mode" })).toHaveCount(0);
  expect(access.at(-1)?.guestOnly).toBe(false);
});
