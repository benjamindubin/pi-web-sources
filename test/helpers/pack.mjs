import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

export async function unpack(temp) {
  const [packed] = JSON.parse(
    execFileSync("npm", ["pack", "--json", "--pack-destination", temp], {
      cwd: root,
      encoding: "utf8",
    }),
  );
  assert.deepEqual(
    packed.files.map((f) => f.path).sort(),
    [
      "CHANGELOG.md",
      "LICENSE",
      "README.md",
      "docs/reference.md",
      "docs/settings.md",
      "index.ts",
      "lib/hosted.ts",
      "lib/page.ts",
      "lib/text.ts",
      "lib/search.ts",
      "lib/transport.ts",
      "lib/untrusted-fence.ts",
      "messages.json",
      "package.json",
    ].sort(),
  );
  await writeFile(join(temp, "package.json"), '{"name":"pack-probe","private":true}\n');
  execFileSync(
    "npm",
    ["install", "--omit=peer", "--ignore-scripts", "--no-audit", "--no-fund", join(temp, packed.filename)],
    { cwd: temp },
  );
  return join(temp, "node_modules", "pi-web-sources");
}

export async function registerPackage(temp, packagePath, cli) {
  const cwd = join(temp, "project");
  const agentDir = join(temp, "agent");
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDir, { recursive: true });
  execFileSync(process.execPath, [cli, "install", packagePath, "--no-approve"], {
    cwd,
    env: { ...process.env, PI_CODING_AGENT_DIR: agentDir, PI_TELEMETRY: "0" },
  });
}
