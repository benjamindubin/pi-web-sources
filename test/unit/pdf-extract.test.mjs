import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { Response } from "undici";
import { defaultPdfMaxPages, extractPdf, fetchPage } from "../../lib/page.ts";
import { drawPdf, makePdf } from "../helpers/pdf.mjs";

test("local extraction reads 150 pages and respects an explicit limit of 25", async () => {
  assert.equal(defaultPdfMaxPages, 500);
  const full = await extractPdf(makePdf(150), defaultPdfMaxPages);
  assert.equal(full.extracted, 150);
  assert.match(full.text, /Page 150 content/);
  const limited = await extractPdf(makePdf(150), 25);
  assert.equal(limited.total, 150);
  assert.equal(limited.extracted, 25);
  assert.match(limited.text, /Page 25 content/);
  assert.doesNotMatch(limited.text, /Page 26 content/);
});

test("500 is a default, not a ceiling", async () => {
  const normal = await extractPdf(makePdf(502), defaultPdfMaxPages);
  assert.equal(normal.extracted, 500);
  assert.equal(normal.total, 502);
  assert.doesNotMatch(normal.text, /Page 501 content/);
  const expanded = await extractPdf(makePdf(502), 501);
  assert.equal(expanded.extracted, 501);
  assert.match(expanded.text, /Page 501 content/);
  assert.doesNotMatch(expanded.text, /Page 502 content/);
});

test("a public PDF uses only its direct download", async (t) => {
  t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected global fetch"));
  const urls = [];
  const page = await fetchPage("https://example.org/citation.pdf", 25, undefined, async (url, init) => {
    urls.push(url.href);
    assert.deepEqual(Object.keys(init.headers), ["user-agent"]);
    return new Response(makePdf(26), { headers: { "content-type": "application/pdf" } });
  });
  assert.deepEqual(urls, ["https://example.org/citation.pdf"]);
  assert.deepEqual(page.pdf, { total: 26, extracted: 25 });
  assert.match(page.text, /Page 25 content/);
});

test("a read that is canceled during the last PDF page returns nothing", async (t) => {
  const { getDocumentProxy } = await import("unpdf");
  const page = await (await getDocumentProxy(makePdf(1), { verbosity: 0 })).getPage(1);
  const caller = new AbortController();
  const reason = new Error("Canceled by the fixture");
  const prototype = Object.getPrototypeOf(page);
  const { getTextContent } = prototype;
  t.mock.method(prototype, "getTextContent", function (...args) {
    caller.abort(reason);
    return getTextContent.apply(this, args);
  });
  await assert.rejects(extractPdf(makePdf(1), 1, caller.signal), (error) => error === reason);
});

/** The text of a page drawn by these operators, in 12 point type unless they say otherwise. */
const drawn = async (operators) => (await extractPdf(drawPdf([`BT /F1 12 Tf ${operators} ET`]), 1)).text;

test("a change of font inside a line adds no space, and a drawn space stays", async () => {
  assert.equal(
    await drawn("72 720 Td (In ) Tj /F2 12 Tf (Roe v. Wade) Tj /F1 12 Tf (, the court) Tj"),
    "In Roe v. Wade, the court",
  );
  assert.equal(await drawn("72 720 Td (inter) Tj /F2 12 Tf (national) Tj"), "international");
  assert.equal(await drawn("72 720 Td (inter) Tj (national) Tj"), "international");
  assert.equal(await drawn("72 720 Td [(inter) -20 (national) -300 (law)] TJ"), "international law");
  assert.equal(await drawn("72 720 Td (a note) Tj /F1 7 Tf 6 Ts (1) Tj 0 Ts /F2 12 Tf (, next) Tj"), "a note1, next");
  // An accent drawn first, and then the letter drawn over it.
  assert.equal(await drawn("72 720 Td [(caf') 300 (e)] TJ"), "caf’e");
  assert.equal(
    await drawn("ET q 2 0 0 2 0 0 cm BT /F1 12 Tf 36 300 Td (inter) Tj /F2 12 Tf (national) Tj ET Q BT"),
    "international",
  );
  assert.equal(await drawn("0 1 -1 0 300 72 Tm (inter) Tj /F2 12 Tf (national) Tj"), "international");
});

test("words that are apart on the page stay apart, in any drawing order", async () => {
  assert.equal(await drawn("72 720 Td (one) Tj /F2 12 Tf 30 0 Td (two) Tj"), "one two");
  assert.equal(await drawn("72 720 Td (left) Tj 200 0 Td (right) Tj"), "left right");
  assert.equal(
    await drawn("72 720 Td (first) Tj 0 -14 Td (second) Tj 0 -14 Td /F2 12 Tf (third) Tj"),
    "first\nsecond\nthird",
  );
  // The right column is drawn before the left one.
  assert.equal(await drawn("272 720 Td (right) Tj -200 0 Td (left) Tj"), "right left");
  assert.equal(await drawn("272 720 Td (right) Tj /F2 12 Tf -200 0 Td (left) Tj"), "right left");
  // A form is drawn apart from the text around it, on its own line or on the same one.
  assert.equal(await drawn("72 720 Td (before) Tj ET /X1 Do BT 72 600 Td (after) Tj"), "before\nformed\nafter");
  assert.equal(await drawn("72 700 Td (before) Tj ET /X1 Do BT 400 700 Td (after) Tj"), "before formed after");
});

/** Read a PDF in a new process, after `before` has changed Promise, and return what the process printed. */
function readWith(before, after) {
  const url = (path) => JSON.stringify(new URL(path, import.meta.url).href);
  const script = `
    import { Response } from ${JSON.stringify(import.meta.resolve("undici"))};
    import { fetchPage } from ${url("../../lib/page.ts")};
    import { drawPdf, makePdf } from ${url("../helpers/pdf.mjs")};
    ${before}
    const answer = async () => new Response(makePdf(2), { headers: { "content-type": "application/pdf" } });
    const page = await fetchPage("https://example.org/report.pdf", 5, undefined, answer)
      .catch((error) => ({ text: "failed: " + error.message }));
    console.log(JSON.stringify({ text: page.text, ...${after} }));`;
  return JSON.parse(execFileSync(process.execPath, ["--input-type=module", "--eval", script], { encoding: "utf8" }));
}

test("a PDF is read where Promise.try is missing", () => {
  const { text, before } = readWith("delete Promise.try; const before = typeof Promise.try;", "{ before }");
  assert.equal(before, "undefined");
  assert.equal(text, "Page 1 content\n\nPage 2 content");
});

test("reading a PDF uses an existing Promise.try and leaves it in place", () => {
  const { text, kept, calls } = readWith(
    `let calls = 0;
    const own = (fn, ...args) => { calls++; return new Promise((resolve) => resolve(fn(...args))); };
    Promise.try = own;`,
    "{ kept: Promise.try === own, calls }",
  );
  assert.equal(text, "Page 1 content\n\nPage 2 content");
  assert.equal(kept, true);
  assert.ok(calls > 0);
});
