import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import tauriConfig from "../src-tauri/tauri.conf.json" with { type: "json" };

const [artifactsDir, platform, outputDir = artifactsDir] = process.argv.slice(2);
const repository = process.env.GITHUB_REPOSITORY;
const refName = process.env.GITHUB_REF_NAME;
const { productName, version } = tauriConfig;
const releaseName = `${productName}_${version}`;
const windowsInstaller = "windows-x86_64";

const artifactsByPlatform = {
  macos: [
    { key: "darwin-aarch64", extension: ".app.tar.gz", name: `${releaseName}_aarch64.app.tar.gz` },
  ],
  windows: [
    { key: windowsInstaller, extension: ".exe", name: `${releaseName}_x64-setup.exe` },
    { key: "windows-x86_64-msi", extension: ".msi", name: `${releaseName}_x64_en-US.msi` },
  ],
  linux: [
    { key: "linux-x86_64-appimage", extension: ".AppImage", name: `${releaseName}_amd64.AppImage` },
    { key: "linux-x86_64-deb", extension: ".deb", name: `${releaseName}_amd64.deb` },
    { key: "linux-x86_64-rpm", extension: ".rpm", name: `${productName}-${version}-1.x86_64.rpm` },
  ],
};

if (!artifactsDir || !Object.hasOwn(artifactsByPlatform, platform)) {
  throw new Error("Usage: node scripts/write-tauri-latest-json.mjs <artifacts-directory> <macos|windows|linux> [output-directory]");
}
if (!repository || !refName) {
  throw new Error("GITHUB_REPOSITORY and GITHUB_REF_NAME are required to generate an updater manifest.");
}
if (refName.replace(/^v/, "") !== version) {
  throw new Error(`Release tag ${refName} does not match the Tauri version ${version}.`);
}

const files = readdirSync(artifactsDir, { withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => entry.name);
const platforms = {};
for (const { key, extension, name } of artifactsByPlatform[platform]) {
  const candidates = files.filter((file) => file.toLowerCase().endsWith(extension.toLowerCase()));
  if (candidates.length !== 1 || candidates[0] !== name) {
    throw new Error(`Expected exactly one ${extension} updater artifact named ${name}; found ${candidates.join(", ") || "none"}.`);
  }
  const signaturePath = join(artifactsDir, `${name}.sig`);
  const signature = readFileSync(signaturePath, "utf8").trim();
  if (!signature) throw new Error(`Empty updater signature: ${signaturePath}`);

  platforms[key] = {
    signature,
    url: `https://github.com/${repository}/releases/download/${encodeURIComponent(refName)}/${encodeURIComponent(name)}`,
  };
}

const manifest = { version, pub_date: new Date().toISOString(), platforms };
mkdirSync(outputDir, { recursive: true });
writeFileSync(join(outputDir, `latest-${platform}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
if (platform === "windows") {
  const legacy = { ...manifest, platforms: { [windowsInstaller]: platforms[windowsInstaller] } };
  writeFileSync(join(outputDir, "latest.json"), `${JSON.stringify(legacy, null, 2)}\n`);
}
