import assert from "node:assert/strict";
import { test } from "node:test";
import { ProxyAgent, Response } from "undici";
import { ProviderError, readHosted, searchHosted } from "../../lib/hosted.ts";

const sse = (payload) =>
  new Response(`event: message\ndata: ${JSON.stringify(payload)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
const toolText = (text) => ({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text }] } });
const sent = (init) => JSON.parse(init.body).params;
const briefOf = async (promise) => {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ProviderError, String(error));
    return error.brief;
  }
  assert.fail("The call should have failed");
};

test("an Exa search posts the query once and returns each result's highlights", async () => {
  const reply = [
    "Title: First source\nURL: https://example.org/first\nPublished: N/A\nAuthor: N/A\nHighlights:\nFirst passage.\n\n| a | b |\n| --- | --- |\n\nSecond paragraph.",
    "Title: N/A\nURL: https://example.org/second\nPublished: N/A\nAuthor: N/A\nHighlights:\nSecond passage.",
    "Title: Private\nURL: http://127.0.0.1/admin\nPublished: N/A\nAuthor: N/A\nHighlights:\nNever returned.",
  ].join("\n\n---\n\n");
  let calls = 0;
  const hits = await searchHosted("exa", 'fixture "exact phrase"', undefined, undefined, async (url, init) => {
    calls++;
    assert.equal(url.href, "https://mcp.exa.ai/mcp");
    assert.equal(init.method, "POST");
    assert.equal(init.credentials, "omit");
    assert.deepEqual(Object.keys(init.headers).sort(), ["accept", "content-type", "user-agent"]);
    assert.deepEqual(sent(init), {
      name: "web_search_exa",
      arguments: { query: 'fixture "exact phrase"', objective: 'fixture "exact phrase"', numResults: 5 },
    });
    return sse(toolText(reply));
  });
  assert.equal(calls, 1);
  assert.deepEqual(hits, [
    {
      url: "https://example.org/first",
      title: "First source",
      text: "First passage.\n\n| a | b |\n| --- | --- |\n\nSecond paragraph.",
    },
    { url: "https://example.org/second", title: "example.org", text: "Second passage." },
  ]);
});

test("an Exa result that is mostly line breaks does not hold Pi up", async () => {
  const text = `First passage.${"\n".repeat(100_000)}Last passage.`;
  const reply = `Title: Source\nURL: https://example.org/first\nHighlights:\n${text}\n\n---\n\n`;
  const start = performance.now();
  const hits = await searchHosted("exa", "fixture", undefined, undefined, async () => sse(toolText(reply)));
  const took = performance.now() - start;
  assert.equal(hits[0].text, text);
  assert.ok(took < 500, `${Math.round(took)} ms`);
});

test("a Parallel search drops quotation marks from the keyword query and uses the search proxy", async () => {
  const hits = await searchHosted(
    "parallel",
    'fixture "exact phrase"',
    "http://proxy.example.org:8080",
    undefined,
    async (url, init) => {
      assert.equal(url.href, "https://mcp.parallel.ai/mcp");
      assert.ok(init.dispatcher instanceof ProxyAgent);
      assert.deepEqual(sent(init), {
        name: "web_search",
        arguments: { objective: 'fixture "exact phrase"', search_queries: ["fixture exact phrase"] },
      });
      return Response.json(
        toolText(
          JSON.stringify({
            results: [
              { url: "https://example.org/a", title: "\n\tSpaced title ", excerpts: ["One.", " ", "Two."] },
              { url: "not a url", title: "Dropped", excerpts: [] },
            ],
          }),
        ),
      );
    },
  );
  assert.deepEqual(hits, [{ url: "https://example.org/a", title: "Spaced title", text: "One.\n...\nTwo." }]);
});

test("each provider failure carries a short label for the result", async () => {
  const search = (respond) => searchHosted("exa", "fixture", undefined, undefined, async () => respond());
  assert.equal(await briefOf(search(() => new Response("slow down", { status: 429 }))), "rate limit");
  assert.equal(await briefOf(search(() => new Response("broken", { status: 500 }))), "HTTP 500");
  assert.equal(
    await briefOf(
      search(() => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "Rate limit exceeded" } })),
    ),
    "rate limit",
  );
  assert.equal(
    await briefOf(
      search(() =>
        sse({
          jsonrpc: "2.0",
          id: 1,
          result: { isError: true, content: [{ type: "text", text: "Search failed upstream" }] },
        }),
      ),
    ),
    "error",
  );
  // An error reply that leaves out its message is still a failure, not an empty search.
  assert.equal(await briefOf(search(() => Response.json({ jsonrpc: "2.0", id: 1, error: { code: -32000 } }))), "error");
  assert.equal(await briefOf(search(() => new Response("<html>not a reply</html>"))), "unreadable reply");
  assert.equal(
    await briefOf(searchHosted("parallel", "fixture", undefined, undefined, async () => sse(toolText("not json")))),
    "unreadable reply",
  );
});

test("a hosted read returns the page text and the date of the vendor's copy", async () => {
  const page = await readHosted("parallel", "https://example.org/page#part", undefined, async (_url, init) => {
    assert.deepEqual(sent(init), {
      name: "web_fetch",
      arguments: { urls: ["https://example.org/page"], full_content: true },
    });
    return sse(
      toolText(
        JSON.stringify({
          results: [
            {
              url: "https://example.org/page",
              title: " Page ",
              excerpts: ["Short."],
              full_content: "Whole page.",
              acquired_at: "2026-01-02T00:00:00Z",
            },
          ],
          errors: [],
        }),
      ),
    );
  });
  assert.deepEqual(page, { title: "Page", text: "Whole page.", acquired: "2026-01-02T00:00:00Z" });
  await assert.rejects(
    readHosted("parallel", "https://example.org/page", undefined, async () =>
      sse(
        toolText(
          JSON.stringify({ results: [], errors: [{ url: "https://example.org/page", error_type: "fetch_error" }] }),
        ),
      ),
    ),
    /parallel could not read the page: fetch_error/,
  );
  const exa = await readHosted("exa", "https://example.org/page", undefined, async (_url, init) => {
    assert.equal(sent(init).name, "web_fetch_exa");
    assert.deepEqual(sent(init).arguments.urls, ["https://example.org/page"]);
    return sse(
      toolText(
        "# Page title\nURL: https://example.org/page\nPublished: 2026-01-02\nAuthor: Example Author\n\nBody line one.\n\nAuthor: a line of the page itself.",
      ),
    );
  });
  assert.deepEqual(exa, { title: "Page title", text: "Body line one.\n\nAuthor: a line of the page itself." });
});

test("a hosted read is rejected when the reply is for another page or has no page header", async () => {
  const exa = (text) =>
    briefOf(readHosted("exa", "https://example.org/page?id=1", undefined, async () => sse(toolText(text))));
  assert.equal(await exa("# Other\nURL: https://example.org/other?id=1\n\nText of another page."), "different page");
  assert.equal(await exa("# Other\nURL: https://example.org/page?id=2\n\nText of another page."), "different page");
  assert.equal(await exa("# Other\nURL: https://example.net/page?id=1\n\nText of another page."), "different page");
  assert.equal(await exa("Text with no header at all."), "unreadable reply");
  // The same page by another scheme, host form, port or trailing slash is another address.
  for (const other of [
    "http://example.org/page?id=1",
    "https://www.example.org/page?id=1",
    "https://example.org:8443/page?id=1",
    "https://example.org/page/?id=1",
    "https://example.org/Page?id=1",
  ]) {
    assert.equal(await exa(`# Other\nURL: ${other}\n\nText of another page.`), "different page", other);
  }
  // A reply that holds only the header, with or without a final line break, has no page text.
  const asked = "https://example.org/page?id=1";
  for (const reply of [
    `# Title\nURL: ${asked}\nAuthor: Jane Doe`,
    `# Title\nURL: ${asked}\nPublished: 2026-01-02\nAuthor: Jane Doe\n`,
    `# Title\nURL: ${asked}`,
    `# Title\nURL: ${asked}\n\n`,
    `# Title\nURL: ${asked}\nAuthor: Jane Doe\n\n  \n`,
  ]) {
    assert.equal(
      await exa(reply),
      reply.endsWith("Doe\n") ? "unreadable reply" : "no page text",
      JSON.stringify(reply),
    );
  }
  const noText = (body) =>
    briefOf(
      readHosted("parallel", asked, undefined, async () =>
        sse(toolText(JSON.stringify({ results: [{ url: asked, title: "Empty", ...body }] }))),
      ),
    );
  assert.equal(await noText({ full_content: "  " }), "no page text");
  assert.equal(await noText({ excerpts: [] }), "no page text");
  assert.equal(await noText({ excerpts: [" ", "\n"] }), "no page text");
  assert.equal(await noText({ excerpts: [" ", 7, null, "\t"] }), "no page text");
  const kept = await readHosted("parallel", asked, undefined, async () =>
    sse(
      toolText(JSON.stringify({ results: [{ url: asked, title: "Kept", excerpts: [" ", "One.", null, "Two.", ""] }] })),
    ),
  );
  assert.equal(kept.text, "One.\n...\nTwo.");
  const parallel = (url) =>
    briefOf(
      readHosted("parallel", "https://example.org/page?id=1", undefined, async () =>
        sse(toolText(JSON.stringify({ results: [{ url, title: "Other", full_content: "Text of another page." }] }))),
      ),
    );
  assert.equal(await parallel("https://example.org/elsewhere"), "different page");
  assert.equal(await parallel("https://www.example.org/page?id=1"), "different page");
  assert.equal(await parallel(undefined), "different page");
});

test("a hosted read sends no request for a URL that is not public", async () => {
  let requests = 0;
  const spy = async () => {
    requests++;
    return sse(toolText("# Title\nURL: https://example.org/\n\nText."));
  };
  for (const provider of ["parallel", "exa"]) {
    for (const url of [
      "http://127.0.0.1/admin",
      "http://localhost/",
      "http://10.0.0.5/",
      "http://169.254.169.254/latest",
      "file:///etc/hosts",
      "https://user:pass@example.org/",
    ]) {
      await assert.rejects(readHosted(provider, url, undefined, spy), /public address|public HTTP or HTTPS URL/);
    }
  }
  assert.equal(requests, 0);
  // The spy does answer a public URL, so the count above is meaningful.
  await readHosted("exa", "https://example.org/", undefined, spy);
  assert.equal(requests, 1);
});

test("a hosted read honors HTTPS_PROXY when NODE_USE_ENV_PROXY=1 and blocks private target URLs", async (t) => {
  const keys = ["NODE_USE_ENV_PROXY", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });
  for (const k of keys) delete process.env[k];
  process.env.NODE_USE_ENV_PROXY = "1";
  process.env.HTTPS_PROXY = "http://127.0.0.1:18080";

  let usedProxy = false;
  const page = await readHosted("parallel", "https://example.org/page", undefined, async (url, init) => {
    assert.equal(url.href, "https://mcp.parallel.ai/mcp");
    usedProxy = init.dispatcher instanceof ProxyAgent;
    return sse(
      toolText(
        JSON.stringify({
          results: [{ url: "https://example.org/page", title: "Proxied", full_content: "Proxied page text." }],
          errors: [],
        }),
      ),
    );
  });
  assert.ok(usedProxy);
  assert.deepEqual(page, { title: "Proxied", text: "Proxied page text.", acquired: undefined });

  await assert.rejects(readHosted("parallel", "http://127.0.0.1/admin", undefined, assert.fail), /public address/);
});
