// The check workflow tests Linux and macOS, and its final "check" job, which a pull request waits for, fails
// when either system failed.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../../.github/workflows/check.yml", import.meta.url), "utf8");

/** The text of one job, from its name to the next job. @param {string} name */
const jobs = workflow.slice(workflow.indexOf("\njobs:\n")).split(/\n(?= {2}\S)/);
const job = (name) => jobs.find((part) => part.startsWith(`  ${name}:\n`)) ?? "";

test("Linux and macOS each run script/test with every checker required", () => {
  for (const [name, runner] of [
    ["linux", "ubuntu-24.04"],
    ["macos", "macos-15"],
  ]) {
    assert.match(job(name), new RegExp(`runs-on: ${runner}\\n`), name);
    assert.match(job(name), /CHECK_REQUIRE_ALL: "1"/, name);
    assert.match(job(name), /run: npm ci\n/, name);
    assert.match(job(name), /run: script\/test --installed\n/, name);
  }
});

test("the check job passes only when Linux passed and macOS passed or did not run", () => {
  assert.match(job("check"), /needs: \[linux, macos\]\n {4}if: always\(\)\n/);
  const script = /run: \|\n((?: {10}.*\n)+)/.exec(job("check"))?.[1] ?? "exit 3";
  const status = (/** @type {string} */ linux, /** @type {string} */ macos) =>
    spawnSync("sh", ["-ec", script], { env: { ...process.env, LINUX: linux, MACOS: macos } }).status;
  assert.equal(status("success", "success"), 0);
  assert.equal(status("success", "skipped"), 0);
  for (const bad of ["failure", "cancelled"]) assert.notEqual(status("success", bad), 0, `macOS ${bad}`);
  for (const bad of ["failure", "cancelled", "skipped"]) assert.notEqual(status(bad, "success"), 0, `Linux ${bad}`);
});

test("every action is pinned to a commit", () => {
  const actions = [...workflow.matchAll(/uses: (\S+)/g)].map((match) => match[1]);
  assert.ok(actions.length > 0);
  for (const action of actions) assert.match(action, /@[0-9a-f]{40}$/);
});
