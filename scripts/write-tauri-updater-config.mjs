import { writeFileSync } from "node:fs";

const [outputPath, platform] = process.argv.slice(2);
if (!outputPath || !["macos", "windows", "linux"].includes(platform)) {
  throw new Error("Usage: node scripts/write-tauri-updater-config.mjs <output-path> <macos|windows|linux>");
}

const repository = process.env.GITHUB_REPOSITORY;
const pubkey = process.env.TAURI_UPDATER_PUBKEY?.trim();
const isWindows = platform === "windows";
const customEndpoint = isWindows && process.env.TAURI_UPDATER_ENDPOINT?.trim();
const endpoint = customEndpoint || (repository &&
  `https://github.com/${repository}/releases/latest/download/latest-${platform}.json`);

if (!pubkey) {
  throw new Error("TAURI_UPDATER_PUBKEY is required to build updater-enabled installers.");
}

if (!endpoint) {
  throw new Error(`GITHUB_REPOSITORY is required for the default ${platform} updater endpoint.`);
}

const bundle = { createUpdaterArtifacts: isWindows };
if (platform === "linux") {
  bundle.linux = { rpm: { compression: { type: "zstd", level: 3 } } };
}

const updater = { endpoints: [endpoint], pubkey };
if (isWindows) updater.windows = { installMode: "passive" };

writeFileSync(outputPath, `${JSON.stringify({ bundle, plugins: { updater } }, null, 2)}\n`);
