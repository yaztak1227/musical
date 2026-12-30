# Musical Development

Musical uses React / TypeScript for the frontend and Rust for local file scanning, tag handling, playback integration, and Tauri commands.

## Stack

- Tauri 2
- React 19
- TypeScript
- Vite
- Rust stable
- SQLite via `rusqlite`
- Audio tag reading / writing via `lofty`
- Playwright

## Recommended Tools

| Tool | Version |
| --- | --- |
| Node.js | 24.15.0 |
| npm | 11.x |
| Rust | stable |

Version files in this repository:

- `.mise.toml`
- `.node-version`
- `.nvmrc`
- `rust-toolchain.toml`

## Setup

Install dependencies:

```bash
npm install
```

Install the Playwright browser if needed:

```bash
npx playwright install chromium
```

## Desktop Mode

```bash
npm run tauri dev
```

This runs the real Tauri desktop app. Use it for local folder scanning, audio playback, tag editing, and artwork saving.

In debug builds, the Web app opened from `http://127.0.0.1:1422/` or its LAN URL reads the current workspace `dist` with no-cache headers. Run `npm run build` after frontend changes to update that Web view. Audio-analysis APIs and remote-player transport remain unchanged. Release builds serve the `dist` embedded in the executable.

MCP packaging and runtime:

- Development uses Node `24.15.0` for frontend tooling and to generate the MCP tool manifest from the TypeScript catalog.
- The MCP Streamable HTTP server runs in the Tauri Rust main process. Release packages do not contain or start a `musical-node` external binary; builds generate only the embedded Rust tool manifest from the TypeScript catalog.
- Development builds optimize the `sha2` dependency so first-use integrity checks for the pinned semantic-search model finish within MCP client timeouts. The model is still verified before and after loading.
- No runtime sidecar path is resolved. The MCP URL, settings, and 51-tool catalog are unchanged.
- Run **Build app** manually on the default branch before pushing a release tag. Each OS runs its own tests, native build and package checks. Tauri runs the frontend build once. macOS signs the app before archiving it. The updater signer signs the final macOS and Linux packages. Windows uses the signatures from the Tauri build. If macOS runners are busy, use **Retry only the Apple silicon build** with a different host. The Intel runner cross-compiles the app and test binaries for Apple silicon because the pinned ONNX Runtime has no Intel Mac binary. Run the Rust tests on Apple silicon before using this fallback. CI checks the executable architecture before signing.
- A release tag reuses each successful job from the same workflow, exact commit and default branch when an immutable archive with a SHA-256 digest is available. Missing or ineligible artifacts trigger a native build for that OS. A digest mismatch stops publication. There is no cross-platform completion barrier.
- Each platform uploads its installers before updating its own GitHub Release manifest. Mac (Apple silicon) uses `latest-macos.json`, Windows x64 uses `latest-windows.json` (EXE or MSI), and Linux x64 uses `latest-linux.json` (AppImage, DEB or RPM). Older Windows releases use `latest.json`. New releases carry forward the previous feeds until replacements arrive. The base development config has no update feed. The optional `TAURI_UPDATER_ENDPOINT` override applies to Windows only.
- CI checks the MCP catalog and Rust protocol tests without staging or starting `musical-node`, and verifies that real bundles contain the frontend and NOTICE files but no legacy Node sidecar assets. The release app smoke test starts the built executable and verifies MCP initialization, tool discovery, and a Rust tool call. Run `npm run test:mcp:dev-server` separately to test the development-only JavaScript MCP server.
- Release verification checks the platform packages after bundling. Tauri does not place bundled NOTICE resources beside the standalone staging executable, so the staging directory is not a release artifact check.

The dev browser route does not open automatically by default. To open it at startup:

```bash
MUSICAL_OPEN_DEV_BROWSER=1 npm run tauri dev
```

Or pass the app flag:

```bash
npm run tauri -- dev -- --open-dev-browser
```

## Mock Web Mode

```bash
VITE_MOCK_DATA=true npm run dev -- --host 127.0.0.1 --port 1423
```

Open:

```text
http://127.0.0.1:1423/
```

Mock web mode is for UI development and Playwright validation. It does not scan local folders, play real local files, or save tags through Tauri APIs.

## Commands

Build the frontend:

```bash
npm run build
```

Validate the Agent Plugins 1.0 package without building the app:

```bash
npm run test:agent-plugin
```

Build the desktop app:

```bash
npm run tauri build
```

Run E2E tests:

```bash
npm run test:e2e
```

Run Playwright UI mode:

```bash
npm run test:e2e:ui
```

Inspect development build-cache usage:

```bash
npm run cache:status
```

Before `npm run tauri -- ...` and the Windows development launcher start, Musical checks `src-tauri/target`. If it exceeds 8 GiB by default and no workspace Musical process is running, it runs `cargo clean`. Override the limit with `MUSICAL_BUILD_CACHE_LIMIT_GB`, or use `npm run cache:prune` for an explicit cleanup while the app is stopped. Development and test profiles omit full dependency debug symbols to reduce growth across build generations.

## Key Files

- [src/App.tsx](src/App.tsx)
- [src/App.css](src/App.css)
- [src/components/AlbumBrowser.tsx](src/components/AlbumBrowser.tsx)
- [src/lib/tagEditing.ts](src/lib/tagEditing.ts)
- [src-tauri/src/lib.rs](src-tauri/src/lib.rs)
- [src-tauri/src/library.rs](src-tauri/src/library.rs)
- [src-tauri/Cargo.toml](src-tauri/Cargo.toml)
- [playwright.config.ts](playwright.config.ts)
