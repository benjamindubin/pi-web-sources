import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { registerPackage, unpack } from "../helpers/pack.mjs";
import { call, responseId, startPi, webTools, withTemp } from "../helpers/pi.mjs";

const cli = await realpath(process.env.PI_BIN ?? execFileSync("which", ["pi"], { encoding: "utf8" }).trim());
const pi = await import(pathToFileURL(join(dirname(cli), "index.js")).href);
const publicUrl = "https://www.iana.org/help/example-domains";
const passage = "These domains may be used as illustrative examples in documents";
const hasPassage = (output) => output.replace(/\s+/g, " ").includes(passage);
await withTemp(async (temp) => {
  const path = await unpack(temp);
  const baseline = await startPi(temp, { pi });
  await registerPackage(temp, path, cli);
  const { session } = await startPi(temp, { pi, packagePath: path });
  try {
    const before = new Set(baseline.session.getAllTools().map((tool) => tool.name));
    const added = session
      .getAllTools()
      .map((tool) => tool.name)
      .filter((name) => !before.has(name))
      .sort();
    assert.deepEqual(added, webTools);
    console.log(JSON.stringify({ pi: execFileSync(cli, ["--version"], { encoding: "utf8" }).trim(), added }));
    const ordered = await call(session, "WebSearch", { query: "IANA reserved example domains" });
    // The first provider in the order answers. A skipped provider would add a "Not used" line here.
    assert.match(ordered, /^Provider: exa\nResponse ID: /);
    assert.match(ordered, /<untrusted_page_content>/);
    console.log("WebSearch (provider order):", ordered.slice(0, 1500));
    const ddg = await call(session, "WebSearch", { query: "IANA reserved example domains", provider: "duckduckgo" });
    console.log("WebSearch (DuckDuckGo):", ddg);
    if (ddg.startsWith("Provider:")) assert.match(ddg, /https:\/\/www\.iana\.org\//);
    const search = await call(session, "WebSearch", { query: "reserved example domains", provider: "wikipedia" });
    assert.match(search, /https:\/\/en\.wikipedia\.org\/wiki\//);
    assert.match(search, /<untrusted_page_content>/);
    console.log("WebSearch (Wikipedia):", search);
    const direct = await call(session, "WebFetch", { url: publicUrl });
    assert.ok(direct.includes(publicUrl) && hasPassage(direct), direct);
    console.log("WebFetch:", direct);
    const claim = "IANA reserves example domain names for use in documentation.";
    const check = await call(session, "source_check", { claim, url: publicUrl, passage });
    assert.match(check, /^passage-found/);
    assert.ok(check.includes(publicUrl) && hasPassage(check));
    const citation = check.split("\n").find((line) => line === publicUrl);
    const follow = await call(session, "WebFetch", { url: citation });
    assert.ok(hasPassage(follow), follow);
    console.log("source_check:", check);
    console.log("WebFetch (followed citation):", follow);
    const saved = await call(session, "get_search_content", {
      responseId: responseId(direct),
      findText: "illustrative",
    });
    assert.ok(hasPassage(saved), saved);
    console.log("get_search_content:", saved);
    // This public page refuses clients that do not declare who they are, so the read goes to a hosted reader.
    const refused = await call(session, "WebFetch", {
      url: "https://www.sec.gov/cgi-bin/browse-edgar?action=getcurrent",
    });
    // The first reader in the order answers.
    assert.match(refused, /\nRoute: parallel\. The site refused the direct read \(HTTP 403\)\. Hosted copy/);
    assert.ok(!refused.includes("\nNot used:"), refused.slice(0, 400));
    assert.match(refused, /EDGAR/);
    console.log("WebFetch (hosted reader):", refused.slice(0, 900));
    const missing = await call(session, "source_check", {
      claim: "This exact sentence is absent from the page.",
      url: publicUrl,
    });
    assert.match(missing, /^missing-evidence:/);
    console.log("source_check (missing):", missing);
  } finally {
    session.dispose();
    baseline.session.dispose();
  }
});
