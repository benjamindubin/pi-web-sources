import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "undici";
import { registerWebSources } from "../../index.ts";
import { fetchPage } from "../../lib/page.ts";
import { drawPdf } from "../helpers/pdf.mjs";
import { call, responseId, startPi, withTemp } from "../helpers/pi.mjs";

const source = "https://example.org/fixture";

/** Run with a site that answers every read with this body. */
async function withPage(body, type, run) {
  await withTemp(async (temp) => {
    const factory = (pi) =>
      registerWebSources(pi, {
        fetchPage: (url, max, signal) =>
          fetchPage(url, max, signal, async () => new Response(body, { headers: { "content-type": type } })),
        searchWeb: () => assert.fail("The fixture must not search"),
        readHosted: () => assert.fail("The fixture must not use a hosted reader"),
      });
    const { session } = await startPi(temp, { extensionFactories: [factory] });
    try {
      await run(session);
    } finally {
      session.dispose();
    }
  });
}

/** Whether each passage is found in a page of plain text. */
async function expectFound(page, passages) {
  await withPage(page, "text/plain", async (session) => {
    for (const [passage, expected] of Object.entries(passages)) {
      const output = await call(session, "source_check", { claim: passage, url: source });
      assert.equal(output.split(":")[0], expected ? "passage-found" : "missing-evidence", `${passage} in ${page}`);
    }
  });
}

test("a passage does not begin or end inside a word", async () => {
  await expectFound("She was guilty. They can't appeal.", {
    "he was guilty": false,
    "She was guilt": false,
    "They can": false,
    "She was guilty": true,
    "was guilty.": true,
    appeal: true,
  });
  await expectFound("Il cite l\u2019homme libre (\u00e9tat).", {
    "l\u2019homme libre": true,
    "homme libre": false,
    tat: false,
    "\u00e9tat": true,
  });
  // A footnote number can follow a word directly, and one can stand before the first word.
  await expectFound("He was guilty2 of it.", { "He was guilty": true });
});

test("a passage does not begin or end inside a number", async () => {
  await expectFound("15 people died. It cost 1.5 million, or 2,500 in all, at -7 degrees and .8 bar for 30km.", {
    "5 people died": false,
    "5 million": false,
    "500 in all": false,
    "It cost 1": false,
    "or 2": false,
    "7 degrees": false,
    "8 bar": false,
    "for 30": false,
    "15 people died": true,
    "1.5 million": true,
    "2,500 in all": true,
    "-7 degrees": true,
  });
  await expectFound("Between 3-5 people died in 2019.", {
    "5 people died in 2019": false,
    "3-5 people died in 2019": true,
  });
});

test("a miss says when the page has the words inside a longer word or number", async () => {
  const note = /but one end of the passage touches something that can belong to it/;
  await withPage("The fine was MX$5 million under 42 U.S.C. \u00a7 1983(a)(1).", "text/plain", async (session) => {
    for (const [claim, isInside] of [
      ["$5 million", true],
      ["42 U.S.C. \u00a7 1983", true],
      ["The fine was 6 million", false],
    ]) {
      const output = await call(session, "source_check", { claim, url: source });
      assert.match(output, /^missing-evidence:/, claim);
      assert.equal(note.test(output), isInside, output);
    }
  });
});

test("a passage with other quotation marks or hyphens is found, and the result says so", async () => {
  const note = "\nThe match differs from the quotation in the form of quotation marks, apostrophes or hyphens.";
  await withPage("It\u2019s a non\u2011binding act.", "text/plain", async (session) => {
    const check = (claim) => call(session, "source_check", { claim, url: source });
    const other = await check("It's a non-binding act.");
    assert.match(other, /^passage-found:/);
    assert.ok(other.includes(note), other);
    assert.ok(other.includes("\nIt\u2019s a non\u2011binding act.\n"), other);
    const exact = await check("It\u2019s a non\u2011binding act.");
    assert.match(exact, /^passage-found:/);
    assert.ok(!exact.includes(note), exact);
    assert.match(await check("binding"), /^missing-evidence:/);
  });
});

test("a passage is found at a later place when the first one is inside a word", async () => {
  await expectFound("She was guilty. The court said he was guilty.", { "he was guilty": true });
  await expectFound("15 people died there and 5 people died here.", { "5 people died": true });
});

test("a quotation of many pages is found", async () => {
  const page = Array.from({ length: 6_000 }, (_, i) => `Sentence ${i} of it.\n`).join("");
  await withPage(page, "text/plain", async (session) => {
    const output = await call(session, "source_check", { claim: page, url: source });
    assert.match(output, /^passage-found:/);
  });
});

test("a passage in a script without spaces is found inside running text", async () => {
  await expectFound("裁判所は被告が有罪であると判断した。罰金は15万円です。", {
    被告が有罪である: true,
    罰金は15万円: true,
    "5万円": false,
  });
  await expectFound("法院认为被告有罪并判处罚金。", { 被告有罪: true });
  await expectFound("ศาลตัดสินว่าจำเลยมีความผิด", { จำเลยมีความผิด: true });
});

test("saved text is searched across line breaks and repeated spaces", async () => {
  await withPage("The court\n  held\u00a0that   the statute\n\nis void.", "text/plain", async (session) => {
    const id = responseId(await call(session, "WebFetch", { url: source }));
    for (const findText of ["COURT held that the", "the  statute\nis void", "held "]) {
      const output = await call(session, "get_search_content", { responseId: id, findText });
      assert.match(output, /^Saved page text\. Match at offset \d+\./, findText);
    }
    assert.match(await call(session, "get_search_content", { responseId: id, findText: "courtheld" }), /^No matching/);
    // The offset counts from the title, which stands above the address and the text.
    const above = `example.org\n${source}\n`.length;
    const later = await call(session, "get_search_content", { responseId: id, findText: "is void" });
    assert.ok(later.startsWith(`Saved page text. Match at offset ${above + 37}.`), later);
  });
});

test("a long run of spaces does not hold up a search of saved text", async () => {
  await withPage(`Start.${" ".repeat(100_000)}End.`, "text/plain", async (session) => {
    const id = responseId(await call(session, "WebFetch", { url: source }));
    const start = performance.now();
    const output = await call(session, "get_search_content", { responseId: id, findText: " absent" });
    const took = performance.now() - start;
    assert.match(output, /^No matching/);
    assert.ok(took < 500, `${Math.round(took)} ms`);
  });
});

test("a PDF word that a line end divides is found, and the result says that it was joined", async () => {
  const line = (text, down = -14) => `0 ${down} Td (${text}) Tj`;
  const lines = [
    "The board passed the exam-",
    "ple and noti-",
    "fied a well-",
    "known clerk. He wrote it in plain words.",
  ].map((text) => line(text));
  await withPage(drawPdf([`BT /F1 12 Tf 72 720 Td ${lines.join(" ")} ET`]), "application/pdf", async (session) => {
    const check = (claim) => call(session, "source_check", { claim, url: source });
    const note =
      /\nThe match joins a word that the PDF divides with a hyphen at a line end, so it is not letter for letter\./;
    for (const claim of [
      "passed the example and notified",
      "a well-known clerk",
      "example and notified a well-known",
    ]) {
      const output = await check(claim);
      assert.match(output, /^passage-found:/, claim);
      assert.match(output, note);
      assert.match(output, /exam- ple and noti- fied a well- known/);
    }
    const exact = await check("He wrote it in plain words.");
    assert.match(exact, /^passage-found:/);
    assert.doesNotMatch(exact, note);
    for (const claim of ["The board passed the exam", "ple and", "exam ple", "wellknown clerks"]) {
      assert.match(await check(claim), /^missing-evidence:/, claim);
    }
  });
});

test("text that the page's own markup hides is no evidence, in the article or outside it", async () => {
  const paragraph = "The council met on Tuesday evening and, after two hours of public comment, voted five to two. ";
  const hidden = [
    "hidden",
    'aria-hidden="true"',
    'style="display:none"',
    'style="color: red; DISPLAY : None !important"',
    'style="visibility: hidden"',
    'style="/* note */ display: /* note */ none"',
  ];
  const shown = [
    'style="display:block"',
    'style="--display:none"',
    'style="visibility:visible"',
    'aria-hidden="false"',
  ];
  const claims = (attributes, place) =>
    attributes.map((attribute, i) => [`The ${place} debt ${i} was paid.`, attribute]);
  const inArticle = [...claims(hidden, "first"), ...claims(shown, "second")];
  const inFooter = [...claims(hidden, "third"), ...claims(shown, "fourth")];
  const draw = (all) => all.map(([claim, attribute]) => `<div ${attribute}><p>${claim}</p></div>`).join("");
  const body = `<!doctype html><html><head><title>Vote</title></head><body>
    <article><h1>Library vote</h1><p>${paragraph.repeat(12)}</p>${draw(inArticle)}<p>${paragraph.repeat(12)}</p></article>
    <footer class="footer">${draw(inFooter)}</footer></body></html>`;
  await withPage(body, "text/html", async (session) => {
    for (const [claim, attribute] of [...inArticle, ...inFooter]) {
      const output = await call(session, "source_check", { claim, url: source });
      const expected = shown.includes(attribute) ? "passage-found" : "missing-evidence";
      assert.equal(output.split(":")[0], expected, `${claim} ${attribute}`);
    }
  });
  for (const page of [
    '<html style="display:none"><body><p>All hidden.</p></body></html>',
    '<body style="visibility:hidden"><p>All hidden.</p></body>',
  ]) {
    const read = await fetchPage(
      source,
      1,
      undefined,
      async () => new Response(page, { headers: { "content-type": "text/html" } }),
    );
    assert.equal(read.text, "", page);
  }
});

test("a passage outside the main part of the page is found in the text of its body", async () => {
  const paragraph = "The council met on Tuesday evening and, after two hours of public comment, voted five to two. ";
  const body = `<!doctype html><html><head><title>Vote</title></head><body>
    <article><h1>Library vote</h1><p>${paragraph.repeat(12)}</p><p>${paragraph.repeat(12)}</p></article>
    <footer class="footer"><p>Correction: the vote was four to three.</p><p hidden>Never shown.</p></footer></body></html>`;
  await withPage(body, "text/html", async (session) => {
    const note =
      "\nFound in the whole text of the page's body, not in the part that WebFetch shows. Read it on the page, because a style sheet can hide it.";
    const footer = await call(session, "source_check", { claim: "the vote was four to three", url: source });
    assert.match(footer, /^passage-found:/);
    assert.ok(footer.includes(note), footer);
    // The saved text is the text that holds the passage.
    const saved = { responseId: responseId(footer), findText: "four to three" };
    assert.match(await call(session, "get_search_content", saved), /^Saved page text\. Match at offset/);
    const article = await call(session, "source_check", { claim: "voted five to two", url: source });
    assert.match(article, /^passage-found:/);
    assert.ok(!article.includes(note), article);
    const read = await call(session, "WebFetch", { url: source });
    assert.match(
      read,
      /\nSome text of the page, such as menus or a footer, is left out here\. source_check searches it too\.\n/,
    );
    assert.ok(!read.includes("four to three"), read);
    const hidden = await call(session, "source_check", { claim: "Never shown.", url: source });
    assert.match(hidden, /^missing-evidence:/);
  });
});

test("a quotation copied with a soft hyphen at a line end is found, and its second half alone is not", async () => {
  await withPage("<p>The contract was non\u00ad\nbinding.</p>", "text/html", async (session) => {
    for (const [claim, expected] of [
      ["The contract was non\u00ad\nbinding.", /^passage-found:/],
      ["binding.", /^missing-evidence:/],
      [" \u00ad ", /^missing-evidence: Give a claim or an expected quotation\./],
    ])
      assert.match(await call(session, "source_check", { claim, url: source }), expected, JSON.stringify(claim));
  });
});

test("the ellipsis that marks a left-out menu is no part of a quotation", async () => {
  const page = "<main><p>Payment is</p><nav>not</nav><p>due. The rest \u2026 is final.</p></main>";
  await withPage(page, "text/html", async (session) => {
    for (const [claim, expected] of [
      ["Payment is \u2026 due.", /^missing-evidence:/],
      ["Payment is due.", /^missing-evidence:/],
      ["Payment is not due.", /^passage-found:/],
      ["The rest \u2026 is final.", /^passage-found:/],
    ])
      assert.match(await call(session, "source_check", { claim, url: source }), expected, claim);
    const refused = await call(session, "source_check", { claim: "Payment is \u2026 due.", url: source });
    assert.ok(!refused.includes("The text has these words"), refused);
  });
  // The text around a match is the page's own, too.
  await withPage(`${page}<footer><p>Example: Payment is \u2026 due.</p></footer>`, "text/html", async (session) => {
    const found = await call(session, "source_check", { claim: "Payment is \u2026 due.", url: source });
    assert.match(found, /^passage-found:/);
    assert.ok(found.includes("Payment is not due.") && found.includes("Example: Payment is \u2026 due."), found);
    // The passage stands only in the footer, so the note says that WebFetch does not show it, and the saved text has it.
    assert.ok(found.includes("not in the part that WebFetch shows"), found);
    const saved = { responseId: responseId(found), findText: "Example: Payment" };
    assert.match(await call(session, "get_search_content", saved), /^Saved page text\. Match at offset/);
  });
});

test("a word that goes on in a left-out part is not a whole word", async () => {
  const page = '<main><p>The payment<span role="navigation">s</span> are due.</p></main>';
  await withPage(page, "text/html", async (session) => {
    for (const [claim, expected] of [
      ["The payment", /^missing-evidence:/],
      ["The payments are due.", /^passage-found:/],
      ["are due.", /^passage-found:/],
    ])
      assert.match(await call(session, "source_check", { claim, url: source }), expected, claim);
  });
});
