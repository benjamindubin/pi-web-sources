import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "undici";
import { registerWebSources } from "../../index.ts";
import { fetchPage } from "../../lib/page.ts";
import { call, responseId, startPi, withTemp } from "../helpers/pi.mjs";

const source = "https://example.org/fixture";
const most = 30_000;

async function withSession(services, run) {
  await withTemp(async (temp) => {
    const factory = (pi) =>
      registerWebSources(pi, {
        fetchPage: () => assert.fail("The fixture must not fetch"),
        searchWeb: () => assert.fail("The fixture must not search"),
        readHosted: () => assert.fail("The fixture must not use a hosted reader"),
        ...services,
      });
    const { session } = await startPi(temp, { extensionFactories: [factory] });
    try {
      await run(session);
    } finally {
      session.dispose();
    }
  });
}
const pageOf = (title, text) => ({ fetchPage: async () => ({ url: source, title, text }) });

/** The text that a result shows inside the fence, which must fit the display size and hold whole characters. */
function shown(output) {
  const text = /<untrusted_page_content>\n\[[^\n]*\]\n\n([\s\S]*)\n<\/untrusted_page_content>$/.exec(output)?.[1];
  assert.ok(text !== undefined, output.slice(0, 300));
  assert.ok(text.length <= most, `${text.length} characters are shown`);
  assert.ok(text.isWellFormed(), "A character is cut in half");
  return text;
}

/** Follow each "Read more" from this result on, and return everything it leads to. */
async function readOn(session, output, id, urlIndex, header) {
  let text = "";
  let next = output;
  for (let at = /offset (\d+)/.exec(next.split("\n\n<")[0]); at; at = /Read more at offset (\d+)/.exec(next)) {
    next = await call(session, "get_search_content", { responseId: id, urlIndex, offset: Number(at[1]) });
    const part = shown(next);
    text += part.startsWith(header) ? part.slice(header.length) : part;
  }
  return text;
}

test("a cut never divides a character, and reading goes on exactly where it stopped", async () => {
  const header = `Title\n${source}\n`;
  // The first cut and the second one both fall inside a character of two code units.
  const text = `${"a".repeat(most - header.length - 1)}\u{1F600}${"\u{1F600}".repeat(most)}end`;
  await withSession(pageOf("Title", text), async (session) => {
    const output = await call(session, "WebFetch", { url: source });
    const first = shown(output);
    assert.ok(first.startsWith(header));
    assert.equal(first + (await readOn(session, output, responseId(output), 0, header)), header + text);
    // An offset inside a character starts at that character.
    const inside = { responseId: responseId(output), offset: most };
    assert.ok(shown(await call(session, "get_search_content", inside)).startsWith(`${header}\u{1F600}`));
  });
});

test("the display size holds a very long title, and all of it can be read", async () => {
  const title = "\u{1F600}t".repeat(25_000);
  await withSession(pageOf(title, "The text itself."), async (session) => {
    const output = await call(session, "WebFetch", { url: source });
    const id = responseId(output);
    const whole = `${title}\n${source}\nThe text itself.`;
    assert.equal(shown(output) + (await readOn(session, output, id, 0, "none")), whole);
    const found = await call(session, "get_search_content", { responseId: id, findText: "text itself" });
    assert.match(found, /Match at offset \d+\./);
    assert.ok(shown(found).endsWith("The text itself."));
    const check = await call(session, "source_check", { claim: "The text itself.", url: source });
    assert.match(
      check,
      /^passage-found:[\s\S]*\nThe text shown is cut\. Read all of it with get_search_content at offset 0\./,
    );
    assert.ok(shown(check).endsWith(`${source}\nThe text itself.`));
  });
});

test("search results fit the display size, and all of them can be read", async () => {
  const hits = ["one", "two", "three"].map((name) => ({
    url: `https://example.org/${name}`,
    title: name,
    text: `${name} `.repeat(3_500) + "\u{1F600}".repeat(1_000),
  }));
  await withSession({ searchWeb: async () => hits }, async (session) => {
    const output = await call(session, "WebSearch", { query: "fixture" });
    const [first, second, third] = hits.map((hit) => `${hit.title}\n${hit.url}\n${hit.text}`);
    const text = shown(output);
    const next =
      /\nTo find words in the rest, call get_search_content\(\{responseId, urlIndex: 1, findText\}\)\. To read on, call it at urlIndex 1, offset \d+, and then from urlIndex 2 on\./;
    assert.match(output, next);
    const id = responseId(output);
    const rest = await readOn(session, output, id, 1, `two\n${hits[1].url}\n`);
    assert.equal(text + rest, `${first}\n\n${second}`);
    assert.equal(shown(await call(session, "get_search_content", { responseId: id, urlIndex: 2 })), third);
  });
  await withSession({ searchWeb: async () => [{ ...hits[0], text: "Short." }] }, async (session) => {
    assert.ok(!(await call(session, "WebSearch", { query: "fixture" })).includes("get_search_content"));
  });
});

test("the pages of a check that found nothing fit the display size", async () => {
  const long = `${source}?${"a".repeat(most)}`;
  const cut = "\nThe text shown is cut.";
  await withSession(pageOf("Title", "Page text."), async (session) => {
    const short = await call(session, "source_check", { claim: "absent", url: source });
    assert.ok(shown(short).endsWith(source) && !short.includes(cut), short);
  });
  const read = async (url) => ({ url, title: "Title", text: "Page text." });
  const fail = async () => {
    throw new Error("fixture is down");
  };
  for (const [fetchFixture, start] of [
    [read, "missing-evidence:"],
    [fail, "source_check failed."],
  ]) {
    await withSession({ fetchPage: fetchFixture }, async (session) => {
      const output = await call(session, "source_check", { claim: "absent", url: long });
      assert.ok(output.startsWith(start), output.slice(0, 200));
      assert.ok(shown(output).startsWith(`Page 1: ${source}?aaa`));
      assert.ok(output.includes(cut), output.slice(0, 200));
    });
  }
});

test("the text around a passage and the text of a failure keep their characters whole", async () => {
  const around = "\u{1F600}".repeat(150);
  await withSession(pageOf("Title", `${around}x. The passage. ${around}`), async (session) => {
    const check = await call(session, "source_check", { claim: "The passage.", url: source });
    assert.match(shown(check), /\u{1F600}x\. The passage\. \u{1F600}/u);
    const id = responseId(check);
    const found = await call(session, "get_search_content", { responseId: id, findText: "passage. \u{1F600}" });
    assert.match(shown(found), /The passage\./);
  });
  const refusal = async () => new Response(`${"a".repeat(299)}\u{1F600}`, { status: 404 });
  const services = { fetchPage: (url, max, signal) => fetchPage(url, max, signal, refusal) };
  await withSession(services, async (session) => {
    assert.match(shown(await call(session, "WebFetch", { url: source })), /^HTTP 404: a{299}$/);
  });
});
