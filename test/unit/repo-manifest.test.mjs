import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const manifest = JSON.parse(readFileSync(new URL("../../repo.json", import.meta.url), "utf8"));
const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));

/**
 * @param {any} manifest
 * @returns {string[]}
 */
function deriveManifestKeys(manifest) {
  const keys = [
    ...manifest.pi_tools.map((/** @type {any} */ tool) => ["pi-tool", manifest.name, tool.name]),
    ...manifest.slash_commands.map((/** @type {any} */ slash) => ["slash-command", manifest.name, slash.name]),
  ].map((key) => JSON.stringify(key));
  assert.equal(new Set(keys).size, keys.length, `duplicate structured capability key: ${keys.join(", ")}`);
  return keys.sort();
}

/**
 * @param {any} manifest
 * @param {string[]} expectedKeys
 */
function assertManifestMatchesCode(manifest, expectedKeys) {
  const actualKeys = deriveManifestKeys(manifest);
  const actualSet = new Set(actualKeys);
  const expectedSet = new Set(expectedKeys);
  const missing = expectedKeys.filter((k) => !actualSet.has(k));
  const extra = actualKeys.filter((k) => !expectedSet.has(k));
  assert.equal(
    missing.length === 0 && extra.length === 0,
    true,
    `repo.json structured keys drifted from code: missing=[${missing.join(", ")}] extra=[${extra.join(", ")}]`,
  );
}

async function deriveCodeKeys() {
  /** @type {string[]} */
  const keys = [];
  const fakePi = /** @type {any} */ ({
    on: (/** @type {string} */ _event, /** @type {(event: object, ctx: object) => void} */ start) =>
      start({}, { sessionManager: { getBranch: () => [] } }),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerTool: (/** @type {any} */ tool) => {
      keys.push(JSON.stringify(["pi-tool", manifest.name, tool.name]));
    },
    registerCommand: (/** @type {string} */ name) => {
      keys.push(JSON.stringify(["slash-command", manifest.name, `/${name}`]));
    },
  });
  for (const relPath of pkg.pi.extensions) {
    const mod = await import(new URL(`../../${relPath}`, import.meta.url).href);
    mod.default(fakePi);
  }
  return keys.sort();
}

test("repo.json structured capability keys match pi-web-sources tool registrations", async () => {
  assert.deepEqual(manifest.commands, []);
  assert.equal(pkg.bin, undefined);
  assert.deepEqual(manifest.slash_commands, []);
  const expected = await deriveCodeKeys();
  assertManifestMatchesCode(manifest, expected);
});

test("manifest drift check fails when a Pi tool is omitted or renamed", async () => {
  const expected = await deriveCodeKeys();
  const omitted = structuredClone(manifest);
  omitted.pi_tools = omitted.pi_tools.filter((/** @type {any} */ tool) => tool.name !== "source_check");
  assert.throws(
    () => assertManifestMatchesCode(omitted, expected),
    (err) => err instanceof Error && err.message.includes('["pi-tool","pi-web-sources","source_check"]'),
  );
  const renamed = structuredClone(manifest);
  renamed.pi_tools = renamed.pi_tools.map((/** @type {any} */ tool) =>
    tool.name === "WebFetch" ? { ...tool, name: "WebRead" } : tool,
  );
  assert.throws(
    () => assertManifestMatchesCode(renamed, expected),
    (err) =>
      err instanceof Error &&
      err.message.includes('["pi-tool","pi-web-sources","WebFetch"]') &&
      err.message.includes('["pi-tool","pi-web-sources","WebRead"]'),
  );
});

test("repo.json declares each development dependency and each program the package check runs", () => {
  const needs = new Map(manifest.needs.map((/** @type {any} */ need) => [need.name, need.version]));
  for (const [name, version] of Object.entries(pkg.devDependencies)) assert.equal(needs.get(name), version, name);
  const script = readFileSync(new URL("../../script/check-package.mjs", import.meta.url), "utf8");
  const programs = [...script.matchAll(/(?:execFileSync|spawnSync)\("([a-z][a-z-]*)"/g)].map((match) => match[1]);
  // npm comes with Node.
  for (const program of new Set(programs)) if (program !== "npm") assert.ok(needs.has(program), program);
});
