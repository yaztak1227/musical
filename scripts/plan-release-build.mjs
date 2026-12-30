import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const runners = { macos: "macos-latest", windows: "windows-latest", linux: "ubuntu-24.04" };

// Only promote immutable artifacts from a successful native job on this exact
// commit. An unfinished job on another OS must not hold up either desktop build.
export function planBuild(env, api) {
  const platforms = Object.entries(runners).map(([name, runner]) => ({
    name, runner, artifact: `musical-${name}`,
  }));
  if (env.GITHUB_EVENT_NAME !== "push" || env.GITHUB_REF_TYPE !== "tag") return platforms;
  if (env.GITHUB_REF_NAME.startsWith("test.")) return platforms.slice(0, 1);

  const branch = env.DEFAULT_BRANCH;
  const sha = env.GITHUB_SHA;
  const query = new URLSearchParams({ event: "workflow_dispatch", branch, head_sha: sha });
  const { workflow_runs } = api(`workflows/build-app.yml/runs?${query}`);
  const run = workflow_runs.find(r =>
    r.event === "workflow_dispatch" && r.head_branch === branch && r.head_sha === sha &&
    r.head_repository?.full_name === env.GITHUB_REPOSITORY &&
    r.path === ".github/workflows/build-app.yml" && r.run_attempt === 1);
  if (!run) return platforms;

  const { jobs } = api(`runs/${run.id}/jobs`);
  const { artifacts } = api(`runs/${run.id}/artifacts`);
  for (const platform of platforms) {
    const passed = jobs.some(j => j.name === `Build ${platform.name}` && j.conclusion === "success");
    const asset = artifacts.find(a => a.name === platform.artifact && !a.expired);
    if (!passed || !asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) continue;
    platform.runner = "ubuntu-24.04";
    platform.archive = asset.id;
    platform.sha256 = asset.digest.slice(7);
  }
  return platforms;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const api = path => JSON.parse(execFileSync("gh", ["api",
    `repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`], { encoding: "utf8" }));
  const platforms = planBuild(process.env, api);
  console.log(platforms);
  appendFileSync(process.env.GITHUB_OUTPUT, `platforms=${JSON.stringify(platforms)}\n`);
}
