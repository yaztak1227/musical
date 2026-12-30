import assert from "node:assert/strict";
import test from "node:test";
import { planBuild } from "../scripts/plan-release-build.mjs";

const env = {
  GITHUB_EVENT_NAME: "push", GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.7.0",
  DEFAULT_BRANCH: "develop", GITHUB_SHA: "abc", GITHUB_REPOSITORY: "owner/project",
};
const run = {
  id: 12, event: "workflow_dispatch", head_branch: "develop", head_sha: "abc",
  head_repository: { full_name: "owner/project" }, path: ".github/workflows/build-app.yml", run_attempt: 1,
};
const names = ["macos", "windows", "linux"];
const digest = "sha256:" + "a".repeat(64);
function api(overrides = {}, expired = false) {
  return path => {
    if (path.startsWith("workflows/")) return { workflow_runs: [{ ...run, ...overrides }] };
    if (path === "runs/12/jobs") return { jobs: names.map(name => ({
      name: "Build " + name, conclusion: name === "linux" ? null : "success",
    })) };
    if (path === "runs/12/artifacts") return { artifacts: names.map((name, id) => ({
      id: id + 1, name: "musical-" + name, expired, digest,
    })) };
    throw Error(path);
  };
}
test("verified desktop packages do not wait for a pending Linux job", () => {
  const plan = planBuild(env, api());
  assert.deepEqual(plan.map(p => p.archive), [1, 2, undefined]);
  assert.equal(plan[0].sha256, digest.slice(7));
  assert.equal(plan[0].runner, "ubuntu-24.04");
});
test("other commits, forks, untrusted branches and expired artifacts build natively", () => {
  for (const lookup of [api({ head_sha: "def" }), api({ head_repository: { full_name: "fork/project" } }),
    api({ head_branch: "feature" }), api({ event: "pull_request" }), api({}, true)]) {
    const plan = planBuild(env, lookup);
    assert.ok(plan.every(p => !p.archive));
    assert.deepEqual(plan.map(p => p.runner), ["macos-15", "windows-latest", "ubuntu-24.04"]);
  }
});
test("manual builds always validate all platforms and test tags build only macOS", () => {
  assert.equal(planBuild({ ...env, GITHUB_EVENT_NAME: "workflow_dispatch" }).length, 3);
  assert.deepEqual(planBuild({ ...env, GITHUB_REF_NAME: "test.check" }).map(p => p.name), ["macos"]);
});

test("a Mac retry keeps verified builds from other operating systems on the same commit", () => {
  const dispatch = { ...env, GITHUB_EVENT_NAME: "workflow_dispatch", MAC_RUNNER: "macos-15-intel", MAC_ONLY: "true" };
  assert.deepEqual(planBuild(dispatch).map(p => p.runner), ["macos-15-intel"]);
  assert.equal(planBuild({ ...dispatch, MAC_RUNNER: "self-hosted" })[0].runner, "macos-15");
  const plan = planBuild(env, path => {
    if (path.startsWith("workflows/")) return { workflow_runs: [{ ...run, id: 13 }, run] };
    if (path === "runs/13/jobs") return { jobs: [{ name: "Build macos", conclusion: "success" }] };
    if (path === "runs/13/artifacts") return { artifacts: [{ name: "musical-macos", id: 42, digest }] };
    return api()(path);
  });
  assert.deepEqual(plan.map(p => p.archive), [42, 2, undefined]);
});
