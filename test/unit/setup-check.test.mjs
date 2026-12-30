import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { withTemp } from "../helpers/pi.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));

/**
 * A checkout with this repository's scripts, a lockfile that holds one runtime package and one dev package, and a
 * stand-in for Pi on PATH that logs each call and lists the packages it was given.
 * @param {string} temp
 * @param {{ installed?: string | null, listed?: boolean, piFails?: boolean, lockfile?: object }} [options]
 */
function checkout(temp, { installed = "1.0.0", listed = true, piFails = false, lockfile } = {}) {
  const repo = join(temp, "checkout");
  cpSync(join(root, "script"), join(repo, "script"), { recursive: true });
  if (existsSync(join(root, "messages.json"))) cpSync(join(root, "messages.json"), join(repo, "messages.json"));
  const lock = lockfile ?? {
    name: "pi-web-sources",
    lockfileVersion: 3,
    packages: {
      "": { name: "pi-web-sources" },
      "node_modules/runtime": { version: "1.0.0" },
      "node_modules/dev-only": { version: "2.0.0", dev: true },
    },
  };
  writeFileSync(join(repo, "package-lock.json"), JSON.stringify(lock));
  if (installed) {
    mkdirSync(join(repo, "node_modules", "runtime"), { recursive: true });
    writeFileSync(join(repo, "node_modules", "runtime", "package.json"), JSON.stringify({ version: installed }));
  }
  const bin = join(temp, "bin");
  mkdirSync(bin);
  const list = listed ? `  ${repo}` : "  /elsewhere/other-package";
  const body = piFails ? 'echo "pi: cannot read settings" >&2; exit 1' : `printf '%s\\n' "User packages:" "${list}"`;
  writeFileSync(join(bin, "pi"), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(temp, "pi.log")}"\n${body}\n`);
  chmodSync(join(bin, "pi"), 0o755);
  return { repo, bin };
}

/** @param {{ repo: string, bin: string }} where */
function check({ repo, bin }) {
  const result = spawnSync(join(repo, "script", "setup"), ["--check"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  return { status: result.status, said: `${result.stdout}${result.stderr}`.trim() };
}

/** Every file under a folder, with its contents. @param {string} folder */
function files(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => {
      const path = join(entry.parentPath, entry.name);
      return [relative(folder, path), readFileSync(path, "utf8")];
    })
    .sort();
}

test("setup --check passes an installed checkout whose packages match the lockfile", async () => {
  await withTemp(async (temp) => {
    const { status, said } = check(checkout(temp));
    assert.equal(status, 0, said);
    assert.equal(said.split("\n").length, 1, said);
  });
});

test("setup --check names a runtime package at another version than the lockfile's", async () => {
  await withTemp(async (temp) => {
    const { status, said } = check(checkout(temp, { installed: "0.9.0" }));
    assert.notEqual(status, 0);
    assert.match(said, /runtime 0\.9\.0 .*1\.0\.0/);
    assert.equal(said.split("\n").length, 1, said);
  });
});

test("setup --check names a runtime package that is not installed", async () => {
  await withTemp(async (temp) => {
    const { status, said } = check(checkout(temp, { installed: null }));
    assert.notEqual(status, 0);
    assert.match(said, /runtime .*not installed/);
  });
});

test("setup --check fails on a lockfile that cannot say which versions to expect", async () => {
  await withTemp(async (temp) => {
    // An npm lockfile of version 1 has no packages map, so it names no installed version to compare.
    const lockfile = { name: "pi-web-sources", lockfileVersion: 1, dependencies: { runtime: { version: "1.0.0" } } };
    const { status, said } = check(checkout(temp, { installed: null, lockfile }));
    assert.notEqual(status, 0);
    assert.match(said, /lockfile can't establish installed versions/);
  });
});

test("setup --check fails when Pi does not list the checkout", async () => {
  await withTemp(async (temp) => {
    const { status, said } = check(checkout(temp, { listed: false }));
    assert.notEqual(status, 0);
    assert.match(said, /Pi does not list/);
  });
});

test("setup --check fails with what pi said when pi list fails", async () => {
  await withTemp(async (temp) => {
    const { status, said } = check(checkout(temp, { piFails: true }));
    assert.notEqual(status, 0);
    assert.match(said, /cannot read settings/);
  });
});

test("setup --check changes no file and only reads Pi's package list", async () => {
  await withTemp(async (temp) => {
    const where = checkout(temp);
    const before = files(where.repo);
    check(where);
    assert.deepEqual(files(where.repo), before);
    const log = join(temp, "pi.log");
    assert.equal(existsSync(log) ? readFileSync(log, "utf8") : "", "list\n");
  });
});
