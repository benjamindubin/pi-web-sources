import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../script/test-workers", import.meta.url));

/**
 * What script/test-workers prints when TEST_LEASE_CORES holds `lease`, or is unset when `lease` is undefined.
 * @param {string | undefined} lease
 */
function workers(lease) {
  const env = { PATH: "/usr/bin:/bin", ...(lease === undefined ? {} : { TEST_LEASE_CORES: lease }) };
  const run = spawnSync(script, { env, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

test("script/test-workers prints the cores a lease granted", () => {
  assert.equal(workers("2"), "2\n");
  assert.equal(workers("12"), "12\n");
});

for (const [name, lease] of /** @type {[string, string | undefined][]} */ ([
  ["no lease", undefined],
  ["an empty lease", ""],
  ["a lease of 0", "0"],
  ["a lease with a leading zero", "03"],
  ["a lease that is not a number", "abc"],
  ["a negative lease", "-2"],
]))
  test(`script/test-workers prints nothing for ${name}, so Node keeps its own default`, () => {
    assert.equal(workers(lease), "");
  });
