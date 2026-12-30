// What `script/setup --check` runs from the checkout's folder. It changes nothing. It passes when every runtime package
// in package-lock.json is installed at its locked version and `pi list` shows this checkout, and prints one line. Else it
// prints the first problem on one line and exits 1. The lines come from messages.json.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";

const messages = JSON.parse(readFileSync(new URL("../messages.json", import.meta.url), "utf8"));
const checkout = process.cwd();
// The shell's folder name may differ from the resolved one, as under a symbolic link. Pi lists the one setup gave it.
const names = new Set([checkout, process.env.PWD].filter(Boolean));

/** A line from messages.json with its {name} fields filled in. @param {string} key @param {Record<string, unknown>} [fields] */
function say(key, fields = {}) {
  return String(messages[key]).replace(/\{(\w+)\}/g, (_, name) => String(fields[name]));
}

/** @param {string} key @param {Record<string, unknown>} [fields] */
function fail(key, fields) {
  console.error(say(key, fields));
  process.exit(1);
}

/** @param {string} path */
function version(path) {
  try {
    return JSON.parse(readFileSync(join(checkout, path, "package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}

let lock;
try {
  lock = JSON.parse(readFileSync(join(checkout, "package-lock.json"), "utf8"));
} catch (error) {
  fail("setupCheckLockUnreadable", { error: error instanceof Error ? error.message : error });
}
// Only a lockfile with a packages map names the version installed at each path.
if (!lock?.packages || typeof lock.packages !== "object") fail("setupCheckLockNoVersions");
// Setup installs without dev and peer packages. An optional package may be left out on this platform.
for (const [path, entry] of Object.entries(lock.packages)) {
  if (!path.startsWith("node_modules/") || entry.dev || entry.devOptional || entry.peer || entry.link) continue;
  const name = path.slice(path.lastIndexOf("node_modules/") + "node_modules/".length);
  const found = version(path);
  if (found === null && entry.optional) continue;
  if (found === null) fail("setupCheckMissing", { name, version: entry.version });
  if (found !== entry.version) fail("setupCheckVersion", { name, found, version: entry.version });
}

const list = spawnSync("pi", ["list"], { encoding: "utf8" });
if (list.error || list.status !== 0) {
  const said = String(list.stderr || list.stdout || list.error?.message || `exit ${list.status}`).trim();
  fail("setupCheckPiFailed", { said: said.split("\n")[0] });
}
const listed = stripVTControlCharacters(list.stdout)
  .split("\n")
  .some((line) => names.has(line.trim()));
if (!listed) fail("setupCheckNotListed", { checkout });
console.log(say("setupCheckInstalled", { checkout }));
