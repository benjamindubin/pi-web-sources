import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "undici";
import { searchWeb } from "../../lib/search.ts";

test("DuckDuckGo returns publisher URLs and ignores ads", async () => {
  const found = await searchWeb("public fixture", "duckduckgo", undefined, undefined, async (url) => {
    assert.equal(url.searchParams.get("q"), "public fixture");
    return new Response(
      `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fsource">Source</a><p class="result__snippet">Public text.</p></div><div class="result result--ad"><a class="result__a" href="https://example.org/ad">Ad</a></div>`,
    );
  });
  assert.deepEqual(found, [{ title: "Source", url: "https://example.org/source", text: "Public text." }]);
});

test("a result without a title is listed under its host name", async () => {
  const found = await searchWeb(
    "public fixture",
    "duckduckgo",
    undefined,
    undefined,
    async () =>
      new Response(
        `<div class="result"><a class="result__a" href="https://example.org/titled">Titled</a></div><div class="result"><a class="result__a" href="https://example.org/source"> </a><p class="result__snippet"> Public text. </p></div>`,
      ),
  );
  assert.deepEqual(found, [
    { title: "Titled", url: "https://example.org/titled", text: "" },
    { title: "example.org", url: "https://example.org/source", text: "Public text." },
  ]);
});
