import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import webSources from "../../index.ts";

/**
 * @typedef {{
 *   name: string,
 *   description: string,
 *   promptGuidelines?: string[],
 *   parameters?: { properties?: Record<string, { description?: string }> },
 * }} RegisteredTool
 */

/** @returns {Map<string, RegisteredTool>} */
function registeredTools() {
  /** @type {Map<string, RegisteredTool>} */
  const tools = new Map();
  const fakePi = /** @type {any} */ ({
    on: (/** @type {string} */ _event, /** @type {(event: object, ctx: object) => void} */ start) =>
      start({}, { sessionManager: { getBranch: () => [] } }),
    getAllTools: () => [],
    getActiveTools: () => [],
    registerTool(/** @type {RegisteredTool} */ tool) {
      tools.set(tool.name, tool);
    },
  });
  webSources(fakePi);
  return tools;
}

const manifest = JSON.parse(readFileSync(new URL("../../repo.json", import.meta.url), "utf8"));

test("WebSearch description, schema, and guidelines match the benchmarked disclosure contract", () => {
  const tool = registeredTools().get("WebSearch");
  assert.ok(tool, "WebSearch must be registered");
  assert.equal(
    tool.description,
    "Find public sources. Sends the query to a public search provider, so never pass confidential, private, or secret terms. Results contain search snippets, not verified quotations.",
  );
  assert.equal(
    tool.parameters?.properties?.query?.description,
    "Public search query safe to disclose to a public search provider",
  );
  assert.deepEqual(tool.promptGuidelines, [
    "WebSearch sends queries to external public search providers. Never include confidential, private, or secret terms in a WebSearch query.",
  ]);
});

test("WebFetch description, schema, and guidelines match the benchmarked exact-URL and hosted-reader disclosure contract", () => {
  const tool = registeredTools().get("WebFetch");
  assert.ok(tool, "WebFetch must be registered");
  assert.equal(
    tool.description,
    "Read an exact public URL supplied by the user or returned by a tool in this run. Never guess or construct a URL from a title or reference number. A failed or empty direct read may send the URL to a hosted reader, so never pass private or secret-bearing URLs. Saves extracted text in this run for get_search_content.",
  );
  assert.equal(
    tool.parameters?.properties?.url?.description,
    "Exact public HTTP or HTTPS URL supplied by the user or returned by a tool",
  );
  assert.deepEqual(tool.promptGuidelines, [
    "Use WebFetch only with an exact public URL supplied by the user or returned by a tool in this run. Never guess or construct a URL from a title, citation, or reference number: use WebSearch first.",
    "WebFetch may send a failed or empty direct read to a hosted reader. Never pass a private, unlisted, or secret-bearing URL to WebFetch.",
  ]);
});

test("source_check says what it sends: the claim to the search providers, and the address to a hosted reader", () => {
  const tool = registeredTools().get("source_check");
  assert.ok(tool, "source_check must be registered");
  assert.equal(
    tool.description,
    "Find a verbatim passage on a public page. Without a URL, the claim is sent to a public search provider to find candidate pages, so never pass confidential, private, or secret terms. A failed or empty direct read may send the URL to a hosted reader, so never pass private, unlisted, or secret-bearing URLs. A match locates evidence. It does not decide whether the claim is true.",
  );
  assert.equal(
    tool.parameters?.properties?.claim?.description,
    "Claim to check. Without a URL, it is sent to a public search provider.",
  );
  assert.equal(
    tool.parameters?.properties?.url?.description,
    "Public source URL, safe to disclose to a hosted reader. When omitted, search for candidate pages.",
  );
  assert.deepEqual(tool.promptGuidelines, [
    "Without a URL, source_check sends the claim to external public search providers. Never include confidential, private, or secret terms in the claim. Pass the URL when you know the page.",
    "source_check may send a failed or empty direct read to a hosted reader. Never pass a private, unlisted, or secret-bearing URL to source_check.",
  ]);
});

test("repo.json pi_tools descriptions match registered tool descriptions", () => {
  const tools = registeredTools();
  const manifestTools = new Map(
    (manifest.pi_tools ?? []).map((/** @type {{ name: string, does: string }} */ item) => [item.name, item.does]),
  );
  assert.equal(manifestTools.size, tools.size);
  for (const [name, tool] of tools) {
    assert.equal(manifestTools.get(name), tool.description, `${name} repo.json does must match index.ts description`);
  }
});
