import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { registerPackage, unpack } from "../helpers/pack.mjs";
import { makePdf } from "../helpers/pdf.mjs";
import { call, startPi, webTools, withTemp } from "../helpers/pi.mjs";

const page = `<!doctype html><html><head><meta charset="utf-8"><title>Minutes &amp; votes</title></head>
<body><main><h1>Library vote</h1><p hidden>Never shown.</p><p>The caf\u00e9 stays &eacute;tag&egrave;re.</p></main></body></html>`;

/** Run with a local proxy that answers every HTTP address with the page, or with a PDF for a .pdf address. */
async function withFixtures(run) {
  const server = http.createServer((request, response) => {
    const pdf = request.url.endsWith(".pdf");
    response.writeHead(200, { "content-type": pdf ? "application/pdf" : "text/html" });
    response.end(pdf ? makePdf(2) : page);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const settings = {
    NODE_USE_ENV_PROXY: "1",
    HTTP_PROXY: `http://127.0.0.1:${server.address().port}`,
    NO_PROXY: undefined,
    no_proxy: undefined,
  };
  const saved = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  const apply = (values) => {
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  apply(settings);
  try {
    await run();
  } finally {
    apply(saved);
    await new Promise((resolve) => server.close(resolve));
  }
}

test("a packed install exposes only the four tools, uses Pi's TypeBox, and reads a page and a PDF", async () =>
  withTemp(async (temp) => {
    const path = await unpack(temp);
    const manifestPath = join(path, "package.json");
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    assert.equal(manifest.peerDependencies.typebox, "*");
    assert.equal(manifest.dependencies.typebox, undefined);
    assert.throws(() => createRequire(manifestPath).resolve("typebox"), { code: "MODULE_NOT_FOUND" });
    const cli = fileURLToPath(new URL("./cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
    const baseline = await startPi(temp);
    await registerPackage(temp, path, cli);
    const { session, loader } = await startPi(temp, { packagePath: path });
    try {
      const old = new Set(baseline.session.getAllTools().map((tool) => tool.name));
      const additions = session
        .getAllTools()
        .map((tool) => tool.name)
        .filter((name) => !old.has(name))
        .sort();
      assert.deepEqual(additions, webTools);
      const loaded = loader.getExtensions().extensions;
      assert.equal(loaded.length, 1);
      assert.equal(loaded[0].commands.size, 0);
      assert.equal(loaded[0].shortcuts.size, 0);
      // The installed copy has the libraries npm chose, without the overrides in package.json.
      await withFixtures(async () => {
        const read = await call(session, "WebFetch", { url: "http://example.org/minutes" });
        assert.match(read, /Library vote\s+The café stays étagère\./);
        assert.doesNotMatch(read, /Never shown|&eacute;/);
        const pdf = await call(session, "WebFetch", { url: "http://example.org/report.pdf" });
        assert.match(pdf, /PDF pages extracted: 2 of 2\.[\s\S]*Page 2 content/);
      });
      console.log(
        JSON.stringify({ addedTools: additions, extensionCommands: 0, extensionShortcuts: 0, privateTypeBox: false }),
      );
    } finally {
      session.dispose();
      baseline.session.dispose();
    }
  }));
