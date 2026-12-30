import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { verifyReleaseBundle } from "../scripts/verify-release-bundle.mjs";
import tauriConfig from "../src-tauri/tauri.conf.json" with { type: "json" };

const NOTICES = [
  "THIRD_PARTY_NOTICES.txt",
  "ONNX_RUNTIME_1.28.0_THIRD_PARTY_NOTICES.txt",
];

test("release base Tauri config supplies a non-null updater config", async () => {
  const config = JSON.parse(
    await readFile(path.join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"),
  );

  assert.equal(typeof config.plugins?.updater, "object");
  assert.ok(config.plugins.updater !== null);
  assert.deepEqual(config.plugins.updater.endpoints, []);
  assert.equal(config.plugins.updater.pubkey, "");
});

test("Windows release workflow starts the built app for an MCP bridge smoke test", async () => {
  const packageJson = JSON.parse(await readFile(path.join(process.cwd(), "package.json"), "utf8"));
  const workflow = await readFile(
    path.join(process.cwd(), ".github", "workflows", "build-app.yml"),
    "utf8",
  );

  assert.equal(packageJson.scripts["smoke:release-app"], "node scripts/smoke-release-app.mjs");
  assert.match(workflow, /name: Smoke release app MCP bridge/);
  assert.match(
    workflow,
    /npm run smoke:release-app -- --executable=src-tauri\/target\/release\/musical\.exe/,
  );
});

test("release workflow builds each platform's distribution bundles without duplicate compilation steps", async () => {
  const [workflow, configSource] = await Promise.all([
    readFile(path.join(process.cwd(), ".github", "workflows", "build-app.yml"), "utf8"),
    readFile(path.join(process.cwd(), "src-tauri", "tauri.conf.json"), "utf8"),
  ]);
  const config = JSON.parse(configSource);

  assert.equal(config.build.beforeBuildCommand, "npm run build");
  assert.doesNotMatch(workflow, /run:\s+(?:npm run build|cargo check)\s*$/m);
  assert.doesNotMatch(workflow, /\bnpm run tauri\b/);
  assert.match(workflow, /matrix\.platform\.runner != 'macos-15-intel'\s+working-directory: src-tauri\s+run: cargo test --locked\s*$/m);
  assert.match(workflow, /matrix\.platform\.runner == 'macos-15-intel'\s+working-directory: src-tauri\s+run: cargo test --locked --target aarch64-apple-darwin --no-run\s*$/m);
  assert.match(workflow, /save-if: \$\{\{ github\.ref_type == 'branch' && github\.ref_name == github\.event\.repository\.default_branch \}\}/);

  assert.match(workflow, /matrix\.platform\.name == 'macos'\s+run: \|\s+rustup target add aarch64-apple-darwin\s+npx --no-install tauri build --target aarch64-apple-darwin --bundles app --config src-tauri\/tauri-updater\.generated\.conf\.json\s*$/m);
  assert.match(workflow, /lipo "src-tauri\/target\/aarch64-apple-darwin\/release\/bundle\/macos\/Musical\.app\/Contents\/MacOS\/musical" -verify_arch arm64\s+codesign --force --deep --sign - "src-tauri\/target\/aarch64-apple-darwin\/release\/bundle\/macos\/Musical\.app"/);
  assert.match(workflow, /codesign --verify --deep --strict --verbose=4 "src-tauri\/target\/aarch64-apple-darwin\/release\/bundle\/macos\/Musical\.app"/);
  assert.match(workflow, /--root=src-tauri\/target\/aarch64-apple-darwin\/release\/bundle\/macos\/Musical\.app/);
  assert.match(workflow, /tar -C src-tauri\/target\/aarch64-apple-darwin\/release\/bundle\/macos -czf/);
  assert.match(workflow, /TAURI_SIGNING_PRIVATE_KEY: \$\{\{ secrets\.TAURI_SIGNING_PRIVATE_KEY \}\}/);
  assert.match(workflow, /npx --no-install tauri build --bundles msi,nsis --config src-tauri\/tauri-updater\.generated\.conf\.json/);

  assert.match(workflow, /matrix\.platform\.name == 'linux'\s+run: npx --no-install tauri build --config src-tauri\/tauri-updater\.generated\.conf\.json\s*$/m);
  assert.match(workflow, /node scripts\/write-tauri-updater-config\.mjs src-tauri\/tauri-updater\.generated\.conf\.json \$\{\{ matrix\.platform\.name \}\}/);
  for (const step of ["Test Rust", "Compile Rust tests for Apple Silicon"]) {
    const rustTest = workflow.indexOf(`name: ${step}`);
    assert.ok(rustTest > workflow.lastIndexOf("npx --no-install tauri build"));
    assert.ok(rustTest < workflow.indexOf("name: Smoke release app MCP bridge"));
  }
});

const updaterEnv = {
  ...process.env,
  GITHUB_REPOSITORY: "fixture-org/fixture-repo",
  GITHUB_REF_NAME: `v${tauriConfig.version}`,
  TAURI_UPDATER_PUBKEY: "fixture-public-key",
  TAURI_UPDATER_ENDPOINT: "",
};

function runUpdaterScript(script, args, env = {}) {
  const result = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], {
    encoding: "utf8",
    env: { ...updaterEnv, ...env },
  });
  assert.ifError(result.error);
  return result;
}

test("updater build config uses platform endpoints and limits overrides to Windows", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "musical-updater-config-"));
  const output = path.join(root, "updater.json");
  const override = "https://updates.example.test/windows.json";

  try {
    for (const platform of ["macos", "windows", "linux"]) {
      const result = runUpdaterScript("write-tauri-updater-config", [output, platform], {
        TAURI_UPDATER_ENDPOINT: platform === "windows" ? "" : override,
      });
      assert.equal(result.status, 0, result.stderr);
      const config = JSON.parse(await readFile(output, "utf8"));
      assert.deepEqual(config.plugins.updater.endpoints, [
        `https://github.com/${updaterEnv.GITHUB_REPOSITORY}/releases/latest/download/latest-${platform}.json`,
      ]);
      assert.equal(config.plugins.updater.pubkey, updaterEnv.TAURI_UPDATER_PUBKEY);
      assert.equal(config.bundle.createUpdaterArtifacts, platform === "windows");
      assert.deepEqual(config.bundle.linux, platform === "linux"
        ? { rpm: { compression: { type: "zstd", level: 3 } } }
        : undefined);
    }

    const custom = runUpdaterScript("write-tauri-updater-config", [output, "windows"], {
      GITHUB_REPOSITORY: "",
      TAURI_UPDATER_ENDPOINT: override,
    });
    assert.equal(custom.status, 0, custom.stderr);
    const config = JSON.parse(await readFile(output, "utf8"));
    assert.deepEqual(config.plugins.updater.endpoints, [override]);
    assert.equal(config.plugins.updater.windows.installMode, "passive");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const updaterVersion = tauriConfig.version;
const updaterAssets = {
  macos: { "darwin-aarch64": `Musical_${updaterVersion}_aarch64.app.tar.gz` },
  windows: {
    "windows-x86_64": `Musical_${updaterVersion}_x64-setup.exe`,
    "windows-x86_64-msi": `Musical_${updaterVersion}_x64_en-US.msi`,
  },
  linux: {
    "linux-x86_64-appimage": `Musical_${updaterVersion}_amd64.AppImage`,
    "linux-x86_64-deb": `Musical_${updaterVersion}_amd64.deb`,
    "linux-x86_64-rpm": `Musical-${updaterVersion}-1.x86_64.rpm`,
  },
};

async function stageUpdaterAssets(directory, names) {
  await Promise.all(names.flatMap((name) => [
    writeFile(path.join(directory, name), "release payload"),
    writeFile(path.join(directory, `${name}.sig`), `signature for ${name}\r\n`),
  ]));
}

for (const [platform, assets] of Object.entries(updaterAssets)) {
  test(`updater manifest publishes signed ${platform} assets by installer type`, async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "musical-updater-manifest-"));
    const output = path.join(root, "manifests");

    try {
      await stageUpdaterAssets(root, Object.values(assets));
      const result = runUpdaterScript("write-tauri-latest-json", [root, platform, output]);
      assert.equal(result.status, 0, result.stderr);
      const manifest = JSON.parse(await readFile(path.join(output, `latest-${platform}.json`), "utf8"));
      assert.equal(manifest.version, updaterVersion);
      assert.ok(Number.isFinite(Date.parse(manifest.pub_date)));
      assert.deepEqual(manifest.platforms, Object.fromEntries(Object.entries(assets).map(([key, name]) => [
        key,
        {
          signature: `signature for ${name}`,
          url: `https://github.com/${updaterEnv.GITHUB_REPOSITORY}/releases/download/${updaterEnv.GITHUB_REF_NAME}/${encodeURIComponent(name)}`,
        },
      ])));
      assert.deepEqual((await readdir(output)).sort(), platform === "windows"
        ? ["latest-windows.json", "latest.json"]
        : [`latest-${platform}.json`]);
      if (platform === "windows") {
        const legacy = JSON.parse(await readFile(path.join(output, "latest.json"), "utf8"));
        assert.deepEqual(legacy, {
          ...manifest,
          platforms: { "windows-x86_64": manifest.platforms["windows-x86_64"] },
        });
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}

test("updater manifest rejects misplaced, duplicate, wrong-version and unsigned assets", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "musical-invalid-updater-"));
  const name = updaterAssets.macos["darwin-aarch64"];
  const [wrongArch, wrongVersion] = [name.replace("aarch64", "x86_64"), name.replace(updaterVersion, "999.0.0")];

  try {
    await stageUpdaterAssets(root, [wrongArch]);
    const run = (env) => runUpdaterScript("write-tauri-latest-json", [root, "macos"], env);
    const assertFailure = (result, pattern) => {
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, pattern);
    };

    assertFailure(run(), /Expected exactly one \.app\.tar\.gz updater artifact/);
    await rm(path.join(root, wrongArch));
    await stageUpdaterAssets(root, [wrongVersion]);
    assertFailure(run(), /Expected exactly one \.app\.tar\.gz updater artifact/);
    await stageUpdaterAssets(root, [name]);
    assertFailure(run(), /Expected exactly one \.app\.tar\.gz updater artifact/);
    await rm(path.join(root, wrongVersion));
    assertFailure(run({ GITHUB_REF_NAME: "v999.0.0" }), /does not match the Tauri version/);
    await writeFile(path.join(root, `${name}.sig`), "  \r\n");
    assertFailure(run(), /Empty updater signature/);
    await rm(path.join(root, `${name}.sig`));
    assertFailure(run(), /ENOENT.*\.sig/);
    assert.ok(!(await readdir(root)).includes("latest-macos.json"));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

function fixturePaths(bundleRoot, platform, layout) {
  if (layout === "macos-app") {
    return {
      mainExecutable: path.join(bundleRoot, "Contents", "MacOS", "musical"),
      nodeSidecar: path.join(bundleRoot, "Contents", "MacOS", "musical-node"),
      resourceDirectory: path.join(bundleRoot, "Contents", "Resources"),
    };
  }
  if (layout === "linux-deb") {
    return {
      mainExecutable: path.join(bundleRoot, "usr", "bin", "musical"),
      nodeSidecar: path.join(bundleRoot, "usr", "bin", "musical-node"),
      resourceDirectory: path.join(bundleRoot, "usr", "lib", "Musical"),
    };
  }
  return {
    mainExecutable: path.join(bundleRoot, platform === "windows" ? "musical.exe" : "musical"),
    nodeSidecar: path.join(
      bundleRoot,
      platform === "windows" ? "musical-node.exe" : "musical-node",
    ),
    resourceDirectory: bundleRoot,
  };
}

async function createBundleFixture(platform, layout) {
  const cleanupRoot = await mkdtemp(path.join(os.tmpdir(), "musical-release-bundle-"));
  const bundleRoot =
    layout === "macos-app" ? path.join(cleanupRoot, "Musical.app") : cleanupRoot;
  const frontendDist = path.join(cleanupRoot, "frontend-dist");
  const paths = fixturePaths(bundleRoot, platform, layout);
  const index =
    '<!doctype html><link rel="stylesheet" href="./assets/app.css"><script type="module" src="./assets/app.js"></script>';

  await Promise.all([
    mkdir(path.dirname(paths.mainExecutable), { recursive: true }),
    mkdir(path.join(paths.resourceDirectory, "resources"), { recursive: true }),
    mkdir(path.join(frontendDist, "assets"), { recursive: true }),
  ]);
  await Promise.all([
    writeFile(
      paths.mainExecutable,
      `main executable fixture\0${index}\0app.css\0app.js\0chunk.js`,
    ),
    ...NOTICES.map((notice) =>
      writeFile(path.join(paths.resourceDirectory, "resources", notice), "notice"),
    ),
    writeFile(path.join(frontendDist, "index.html"), index),
    writeFile(path.join(frontendDist, "assets", "app.js"), "console.log('fixture')"),
    writeFile(path.join(frontendDist, "assets", "app.css"), "body { color: black; }"),
    writeFile(path.join(frontendDist, "assets", "chunk.js"), "console.log('chunk')"),
  ]);
  return { bundleRoot, cleanupRoot, frontendDist, paths };
}

const validLayouts = [
  { layout: "staging", platform: "macos" },
  { layout: "staging", platform: "windows" },
  { layout: "staging", platform: "linux" },
  { layout: "macos-app", platform: "macos" },
  { layout: "windows-install", platform: "windows" },
  { layout: "linux-deb", platform: "linux" },
];

for (const { layout, platform } of validLayouts) {
  test(`release verifier accepts the exact ${platform}/${layout} layout`, async () => {
    const fixture = await createBundleFixture(platform, layout);
    try {
      const result = verifyReleaseBundle(fixture.bundleRoot, {
        frontendDist: fixture.frontendDist,
        layout,
        platform,
      });
      assert.equal(result.platform, platform);
      assert.equal(result.layout, layout);
      assert.equal(result.mainExecutable, fixture.paths.mainExecutable);
      assert.equal(result.nodeSidecar, fixture.paths.nodeSidecar);
      assert.equal(
        result.mcpBundle,
        path.join(fixture.paths.resourceDirectory, "mcp", "server.mjs"),
      );
      assert.deepEqual(
        result.notices,
        NOTICES.map((notice) =>
          path.join(fixture.paths.resourceDirectory, "resources", notice),
        ),
      );
    } finally {
      await rm(fixture.cleanupRoot, { recursive: true, force: true });
    }
  });
}

test("release verifier accepts the explicit staging platform contract", async () => {
  const fixture = await createBundleFixture("windows", "staging");
  try {
    const result = verifyReleaseBundle(fixture.bundleRoot, {
      frontendDist: fixture.frontendDist,
      platform: "staging",
    });
    assert.equal(result.layout, "staging");
    assert.equal(result.mainExecutable, fixture.paths.mainExecutable);
    assert.equal(result.nodeSidecar, fixture.paths.nodeSidecar);
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release verifier CLI accepts the documented staging arguments", async () => {
  const fixture = await createBundleFixture("windows", "staging");
  try {
    const result = spawnSync(
      process.execPath,
      [
        "scripts/verify-release-bundle.mjs",
        "--platform=staging",
        `--root=${fixture.bundleRoot}`,
        `--frontend-dist=${fixture.frontendDist}`,
      ],
      { encoding: "utf8" },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Release bundle verified \(staging\/staging\)/);
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release verifier does not accept a correctly named payload nested below an arbitrary root", async () => {
  const fixture = await createBundleFixture("windows", "windows-install");
  const arbitraryRoot = await mkdtemp(path.join(os.tmpdir(), "musical-release-arbitrary-root-"));
  const nestedRoot = path.join(arbitraryRoot, "unrelated", "Musical");
  try {
    await mkdir(path.dirname(nestedRoot), { recursive: true });
    const { cp } = await import("node:fs/promises");
    await cp(fixture.bundleRoot, nestedRoot, { recursive: true });
    assert.throws(
      () =>
        verifyReleaseBundle(arbitraryRoot, {
          frontendDist: fixture.frontendDist,
          layout: "windows-install",
          platform: "windows",
        }),
      (error) => {
        assert.match(error.message, new RegExp(`musical\\.exe`));
        assert.match(error.message, /at exact release path/);
        return true;
      },
    );
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
    await rm(arbitraryRoot, { recursive: true, force: true });
  }
});

test("release verifier rejects a legacy Node sidecar", async () => {
  const fixture = await createBundleFixture("macos", "macos-app");
  try {
    await writeFile(fixture.paths.nodeSidecar, "legacy sidecar");
    assert.throws(
      () =>
        verifyReleaseBundle(fixture.bundleRoot, {
          frontendDist: fixture.frontendDist,
          layout: "macos-app",
          platform: "macos",
        }),
      (error) => {
        assert(error instanceof Error);
        assert.equal(
          error.message,
          [
            "Release bundle verification failed:",
            `- legacy bundled Node sidecar must not be present: ${fixture.paths.nodeSidecar}`,
          ].join("\n"),
        );
        return true;
      },
    );
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release verifier rejects a legacy MCP sidecar resource", async () => {
  const fixture = await createBundleFixture("linux", "linux-deb");
  const legacyMcp = path.join(fixture.paths.resourceDirectory, "mcp");
  try {
    await mkdir(legacyMcp, { recursive: true });
    await writeFile(path.join(legacyMcp, "server.mjs"), "legacy server");
    assert.throws(
      () =>
        verifyReleaseBundle(fixture.bundleRoot, {
          frontendDist: fixture.frontendDist,
          layout: "linux-deb",
          platform: "linux",
        }),
      (error) => {
        assert(error instanceof Error);
        assert.equal(
          error.message,
          [
            "Release bundle verification failed:",
            `- legacy MCP sidecar resource must not be present: ${path.join(
              fixture.paths.resourceDirectory,
              "mcp",
              "server.mjs",
            )}`,
          ].join("\n"),
        );
        return true;
      },
    );
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release verifier reports every missing exact deployment path", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "musical-release-bundle-missing-"));
  try {
    assert.throws(
      () =>
        verifyReleaseBundle(root, {
          frontendDist: path.join(root, "missing-frontend"),
          layout: "windows-install",
          platform: "windows",
        }),
      (error) => {
        assert.match(error.message, /missing main executable/);
        assert.match(error.message, /THIRD_PARTY_NOTICES\.txt/);
        assert.match(error.message, /frontend payload/);
        return true;
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("release verifier requires index bytes and every asset filename in the main executable", async () => {
  const fixture = await createBundleFixture("windows", "windows-install");
  try {
    await writeFile(fixture.paths.mainExecutable, "main executable fixture\0app.js\0app.css");
    assert.throws(
      () =>
        verifyReleaseBundle(fixture.bundleRoot, {
          frontendDist: fixture.frontendDist,
          layout: "windows-install",
          platform: "windows",
        }),
      /frontend payload/,
    );

    await writeFile(
      fixture.paths.mainExecutable,
      `main executable fixture\0${await readFile(
        path.join(fixture.frontendDist, "index.html"),
      )}`,
    );
    assert.throws(
      () =>
        verifyReleaseBundle(fixture.bundleRoot, {
          frontendDist: fixture.frontendDist,
          layout: "windows-install",
          platform: "windows",
        }),
      /frontend payload/,
    );
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release verifier rejects an absolute build path in the main executable", async () => {
  const fixture = await createBundleFixture("windows", "windows-install");
  try {
    const original = await readFile(fixture.paths.mainExecutable);
    await writeFile(
      fixture.paths.mainExecutable,
      Buffer.concat([
        original,
        Buffer.from("\0D:\\a\\musical\\musical\\src-tauri\\src\\local_server.rs\0"),
      ]),
    );
    assert.throws(
      () =>
        verifyReleaseBundle(fixture.bundleRoot, {
          frontendDist: fixture.frontendDist,
          layout: "windows-install",
          platform: "windows",
        }),
      /main executable contains an absolute build\/workspace path/,
    );
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release verifier does not mistake an HTTPS URL for a Windows drive path", async () => {
  const fixture = await createBundleFixture("macos", "macos-app");
  try {
    const original = await readFile(fixture.paths.mainExecutable);
    await writeFile(
      fixture.paths.mainExecutable,
      Buffer.concat([
        original,
        Buffer.from("\0https://github.com/yaztak1227/musical\0"),
      ]),
    );
    assert.doesNotThrow(() =>
      verifyReleaseBundle(fixture.bundleRoot, {
        frontendDist: fixture.frontendDist,
        layout: "macos-app",
        platform: "macos",
      }),
    );
  } finally {
    await rm(fixture.cleanupRoot, { recursive: true, force: true });
  }
});

test("release tooling pins the exact Node runtime version", async () => {
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  const packageLock = JSON.parse(await readFile("package-lock.json", "utf8"));
  const nodeVersion = (await readFile(".node-version", "utf8")).trim();
  assert.equal(nodeVersion, "24.15.0");
  assert.equal(packageJson.engines?.node, nodeVersion);
  assert.equal(packageLock.packages?.[""]?.engines?.node, nodeVersion);
});

test("Tauri config does not duplicate the package version in the window title", async () => {
  const tauriConfig = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
  assert.equal(tauriConfig.app?.windows?.[0]?.title, "Musical");
});

test("Tauri resource source and target basenames stay aligned for every bundled resource", async () => {
  const tauriConfig = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
  const resources = tauriConfig.bundle?.resources;

  assert.ok(resources && typeof resources === "object" && !Array.isArray(resources));
  for (const [source, target] of Object.entries(resources)) {
    assert.equal(
      path.posix.basename(source),
      path.posix.basename(target),
      `Tauri resource source and target must have the same basename: ${source} -> ${target}`,
    );
  }
});

test("release build does not bundle or prepare a Node sidecar", async () => {
  const packageJson = JSON.parse(await readFile("package.json", "utf8"));
  const tauriConfig = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
  assert.doesNotMatch(packageJson.scripts.build, /prepare:node-runtime/);
  assert.equal(tauriConfig.bundle?.externalBin, undefined);
  assert.equal(
    Object.keys(tauriConfig.bundle?.resources ?? {}).some((source) =>
      /(?:dist-mcp|NODE_RUNTIME_LICENSE)/.test(source),
    ),
    false,
  );
});
