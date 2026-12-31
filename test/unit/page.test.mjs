import assert from "node:assert/strict";
import { test } from "node:test";
import { Response } from "undici";
import { fetchPage, isRefusal, mayRetryRefusal, ReadError } from "../../lib/page.ts";
import { makePdf } from "../helpers/pdf.mjs";

const source = "https://example.org/fixture";
const html = (body, type = "text/html; charset=utf-8") =>
  fetchPage(source, 5, undefined, async () => new Response(body, { headers: { "content-type": type } }));

test("HTML without an html root keeps its text and title", async () => {
  assert.deepEqual(await html(`<div class="section"><h4>Section heading</h4><p>Body text.</p></div>`), {
    url: source,
    title: "example.org",
    text: "Section heading\n\nBody text.",
  });
  assert.deepEqual(await html(`<!doctype html><title>Page title</title><p>Paragraph one.</p><p>Paragraph two.</p>`), {
    url: source,
    title: "Page title",
    text: "Paragraph one.\n\nParagraph two.",
  });
  assert.deepEqual(await html("plain words"), { url: source, title: "example.org", text: "plain words" });
  assert.deepEqual(
    await html(
      `<!doctype html><html><head><title>Full</title></head><body><main><p>Full body.</p></main></body></html>`,
    ),
    { url: source, title: "Full", text: "Full body." },
  );
});

test("a page that omits its body tag keeps its text", async () => {
  assert.deepEqual(await html(`<html><p>Public text.</p></html>`), {
    url: source,
    title: "example.org",
    text: "Public text.",
  });
  assert.deepEqual(
    await html(`<html><head><title>Titled</title></head><h1>Heading</h1><p>After the head.</p></html>`),
    { url: source, title: "Titled", text: "Heading\n\nAfter the head." },
  );
  assert.deepEqual(await html(`<!doctype html><html lang="en"><title>Bare</title><p>Only a paragraph.</p></html>`), {
    url: source,
    title: "Bare",
    text: "Only a paragraph.",
  });
  // The head is never closed, so the paragraph ends it.
  assert.deepEqual(await html(`<html><head><title>Title</title><p>Public text.</p></html>`), {
    url: source,
    title: "Title",
    text: "Public text.",
  });
  assert.deepEqual(await html(`<title>Loose</title><meta charset="utf-8"><p>First.<p>Second.`), {
    url: source,
    title: "Loose",
    text: "First.\n\nSecond.",
  });
});

test("only the head's title names the page, and no title element is page text", async () => {
  assert.deepEqual(await html(`<svg><title>Decorative label</title></svg>`), {
    url: source,
    title: "example.org",
    text: "",
  });
  assert.deepEqual(
    await html(
      `<html><head><title> Real title </title></head><body><svg><title>Chart label</title></svg><p>Body.</p></body></html>`,
    ),
    { url: source, title: "Real title", text: "Body." },
  );
  assert.deepEqual(await html(`<p>Before.</p><title>Late title</title><p>After.</p>`), {
    url: source,
    title: "example.org",
    text: "Before.\n\nAfter.",
  });
});

test("an article keeps its heading, whatever the page says its title is", async () => {
  const heading = "The council voted to close the library";
  const paragraph =
    "The council met on Tuesday evening and, after two hours of public comment, voted five to two. ".repeat(12);
  const article = `<body><article><h1>${heading}</h1><p>${paragraph}</p><p>${paragraph}</p><svg><title>Chart label</title></svg></article><title hidden>Body title</title></body></html>`;
  const archive = "City Meeting Minutes Archive";
  // Each head, and the page title it gives.
  const heads = [
    ["a plain title", `<head><title>${archive}</title></head>`, archive],
    ["a hidden title", `<head><title hidden>${archive}</title></head>`, archive],
    ["an aria-hidden title", `<head><title aria-hidden="true">${archive}</title></head>`, archive],
    ["a hidden head", `<head hidden><title>${archive}</title></head>`, archive],
    ["two titles", `<head><title>${archive}</title><title>Second head title</title></head>`, archive],
    [
      "a nested title first",
      `<head><noscript><title>Fallback title for no script</title></noscript><title>${archive}</title></head>`,
      archive,
    ],
    [
      "only a nested title",
      "<head><noscript><title>Fallback title for no script</title></noscript></head>",
      "example.org",
    ],
    ["a short title", "<head><title>Home</title></head>", "Home"],
    ["no title", "<head></head>", "example.org"],
    ["a title that repeats the heading", `<head><title>${heading}</title></head>`, heading],
    [
      "a title that holds the heading and a site name",
      `<head><title>${heading} | City News</title></head>`,
      `${heading} | City News`,
    ],
    [
      "a meta title that repeats the heading",
      `<head><title>${archive}</title><meta property="og:title" content="${heading}"></head>`,
      archive,
    ],
  ];
  const never = [
    "Chart label",
    "Body title",
    "Second head title",
    "Fallback title for no script",
    archive,
    "City News",
  ];
  for (const [name, head, title] of heads) {
    const page = await html(`<!doctype html><html>${head}${article}`);
    assert.equal(page.title, title, name);
    assert.ok(
      page.text.startsWith(`${heading}\n\nThe council met on Tuesday evening`),
      `${name}: ${page.text.slice(0, 120)}`,
    );
    assert.equal(page.text.split(heading).length, 2, `${name}: the heading appears once`);
    for (const absent of never) assert.ok(!page.text.includes(absent), `${name}: ${absent}`);
  }
});

/** A law as law sites show it: a short text in spans, long notes in a second tab, and menus around both. */
const law = (inside, outside = "") => `<!doctype html><html><head><title>Section 5</title></head><body>
  <header><p>Law Library</p></header><nav><a href="/a">All titles</a></nav>
  ${inside}
    <nav><a href="/4">Section 4</a></nav><h1>Section 5 - Library fees</h1>
    <div class="tab-pane"><div class="section"><span class="num">(a)</span><span class="heading"> In general</span><span class="chapeau">There shall be no fee for a book returned on time, except\u2014</span>
      <div class="paragraph"><span class="num">(1)</span> <div class="content">a map; or</div></div></div></div>
    <div class="tab-pane"><div class="notes"><h2>Notes</h2>${"<p>The committee, after hearing the libraries, the readers and the towns, amended this section, and explained the reasons in its report.</p>".repeat(30)}</div></div>
    <article><p>A side article.</p><footer>Source: Laws of 1976.</footer></article>
  ${outside}<footer><p>Copyright notice of the site.</p></footer></body></html>`;

test("the text of a page is its whole main part, not a guess at the article in it", async () => {
  for (const [name, page] of [
    ["a main element", law("<main>", "</main>")],
    ["a main role", law('<div role="main">', "</div>")],
    ["no main part", law("<div>", "</div>")],
  ]) {
    const { text, body } = await html(page);
    const at = (words) => text.indexOf(words);
    assert.ok(at("There shall be no fee") > at("Section 5 - Library fees"), `${name}: ${text.slice(0, 200)}`);
    assert.ok(at("a map; or") > at("There shall be no fee") && at("Notes") > at("a map; or"), name);
    assert.ok(at("Source: Laws of 1976.") > at("A side article."), name);
    // Menus and the site's footer are left out, and stay in the text of the whole body.
    for (const words of ["All titles", "Section 4", "Copyright notice"]) {
      assert.ok(at(words) < 0, `${name}: ${words}`);
      assert.ok(body.includes(words), `${name}: ${words} in the body`);
    }
  }
  // Each main part counts, and a mark stands where a menu inside the text is left out, so no new sentence arises.
  const { text } = await html(
    "<body><main><nav>Menu</nav><p>Payment is</p><nav>not</nav><p>due.</p></main><main>The law applies.<main>Once.</main></main></body>",
  );
  assert.equal(text, "Payment is\n\n\u2026\n\ndue.\n\n\u2026\n\nThe law applies.\n\nOnce.");
  // A main part without text gives way to the body.
  assert.equal((await html("<body><main></main><p>Outside.</p></body>")).text, "Outside.");
  assert.equal((await html("<body><nav><p>Only a menu.</p></nav></body>")).text, "Only a menu.");
});

test("a heading does not run into the sentence after it", async () => {
  const read = async (page) => (await html(page)).text;
  assert.match(await read(law("<main>", "</main>")), /\(a\) In general There shall be no fee/);
  assert.equal(
    await read("<dl><dt>Fee</dt><dd>None</dd></dl><section>One</section><section>Two</section>"),
    "Fee\n\nNone\n\nOne\n\nTwo",
  );
  assert.equal(
    await read('<p><span class="heading">Fees.</span><span class="text">No fee is due.</span></p>'),
    "Fees. No fee is due.",
  );
  // Parts of one word or name stay together.
  for (const name of [
    '<span class="heading-bold">Black</span><span class="heading-light">Rock Inc.</span>',
    "<span>Mac</span><span>Donald v. Smith</span>",
    "<span>MacDonald</span><span>s</span>",
    "<span>Black</span><span>Rock Inc. denied it.</span>",
    '<span class="heading-bold">Non</span><span class="heading-light">binding agreement</span>',
    '<span class="heading">$</span><span>5 million</span>',
    "Java<span>Script code</span>",
  ])
    assert.equal(await read(`<p>${name}</p>`), name.replace(/<[^>]+>/g, ""), name);
});

test("a page with many small elements is read in a moment", async () => {
  for (const [name, page] of [
    ["spans", "<span>word</span><span>Next word</span>".repeat(20_000)],
    ["footers", `<div>${"<footer>a</footer>".repeat(20_000)}</div>`],
    ["main parts", `${"<main></main>".repeat(20_000)}<p>End.</p>`],
  ]) {
    const started = performance.now();
    await html(`<body>${page}</body>`);
    assert.ok(performance.now() - started < 5_000, `${name}: ${performance.now() - started} ms`);
  }
});

test("a hidden root or body gives a title and no page text", async () => {
  const body = `<article><h1>Hidden heading</h1><p>${"Hidden paragraph text, long enough to count as an article. ".repeat(20)}</p></article>`;
  const pages = [
    `<html><head><title>Shown title</title></head><body hidden>${body}</body></html>`,
    `<html><head><title>Shown title</title></head><body aria-hidden="true">${body}</body></html>`,
    `<html hidden><head><title>Shown title</title></head><body>${body}</body></html>`,
    `<html aria-hidden="true"><head><title>Shown title</title></head><body>${body}</body></html>`,
    `<html><head><title>Shown title</title></head><body><main hidden>${body}</main></body></html>`,
  ];
  for (const page of pages)
    assert.deepEqual(await html(page), { url: source, title: "Shown title", text: "" }, page.slice(0, 70));
  // Only an attribute that hides the element counts.
  const shown = await html(
    `<html><head><title>Shown title</title></head><body aria-hidden="false">${body}</body></html>`,
  );
  assert.ok(shown.text.startsWith("Hidden heading\n\nHidden paragraph text"));
});

test("an empty HTML body is an empty page, not a parser failure", async () => {
  assert.deepEqual(await html(""), { url: source, title: "example.org", text: "" });
  assert.deepEqual(await html(`<!doctype html><title>Redirecting</title><script>location = "/next"</script>`), {
    url: source,
    title: "Redirecting",
    text: "",
  });
});

test("JSON media types with a +json suffix are read as text", async () => {
  const page = await html(`{"type":"Feature"}`, "application/geo+json");
  assert.equal(page.text, `{"type":"Feature"}`);
  await assert.rejects(html("binary", "image/png"), /Use a public text, HTML, JSON, or PDF URL\./);
});

test("a PDF address with an encoded suffix is read as a PDF, whatever general type the site gives it", async () => {
  for (const headers of [{ "content-type": "application/octet-stream" }, {}]) {
    const read = fetchPage(
      "https://example.org/report%2Epdf",
      5,
      undefined,
      async () => new Response(makePdf(1), { headers }),
    );
    const page = await read.catch((error) => ({ text: `refused: ${error.message}` }));
    assert.equal(page.text, "Page 1 content", JSON.stringify(headers));
    assert.deepEqual(page.pdf, { total: 1, extracted: 1 });
  }
});

/** The text of a page sent as these bytes, given as one character per byte. */
const bytes = async (body, type = "text/html") => (await html(Buffer.from(body, "latin1"), type)).text;

test("a page's meta tag names its encoding when the content type does not", async () => {
  const page = (meta) => `<!doctype html><html><head>${meta}</head><body><p>Caf\xe9</p></body></html>`;
  assert.equal(await bytes(page('<meta charset="iso-8859-1">')), "Café");
  assert.equal(await bytes(page(`<meta http-equiv="Content-Type" content="text/html; charset='iso-8859-1'">`)), "Café");
  // The content type comes first, and only the first 1024 bytes are searched.
  assert.equal(await bytes(page('<meta charset="iso-8859-1">'), "text/html; charset=iso-8859-5"), "Cafщ");
  // Two headers that were joined name no encoding.
  const joined = 'text/html; charset="iso-8859-5", text/html; charset=utf-8';
  assert.equal(await bytes(page('<meta charset="iso-8859-1">'), joined), "Café");
  assert.equal(await bytes(page(`${" ".repeat(1024)}<meta charset="iso-8859-1">`)), "Caf\ufffd");
  // A commented tag is not a tag, and other meta tags name no encoding.
  assert.equal(await bytes(page('<!-- <meta charset="iso-8859-5"> --><meta charset="iso-8859-1">')), "Café");
  assert.equal(await bytes(page('<meta name="note" content="charset=iso-8859-1">')), "Caf\ufffd");
  // A page whose meta tag can be read byte by byte is not UTF-16, so the standard takes it as UTF-8.
  assert.equal(await bytes('<meta charset="utf-16"><p>Caf\xc3\xa9</p>'), "Café");
});

test("the content type names its encoding only in its own charset parameter", async () => {
  const page = "<p>Caf\xc3\xa9</p>";
  assert.equal(await bytes(page, 'text/html; note="a; charset=iso-8859-1"'), "Café");
  assert.equal(await bytes(page, 'text/html; note="a; charset=iso-8859-1"; charset=utf-8'), "Café");
  const latin = "<p>Caf\xe9</p>";
  assert.equal(await bytes(latin, 'text/html; note="a; charset=utf-8"; Charset="iso-8859-1"'), "Café");
  // A header that cannot be parsed names nothing, and the page is still read.
  assert.equal(await bytes(page, "text/html, text/html; charset=iso-8859-1"), "<p>Café</p>");
});

test("a content type names the same encoding in a header and in a meta tag", async () => {
  const windows = "<p>Caf\xe9 \x80</p>";
  const utf8 = "<p>Caf\xc3\xa9 \xe2\x82\xac</p>";
  for (const [content, body] of [
    ['text/html; note="x; charset=windows-1252"; charset=utf-8', utf8],
    ['text/html; note="x; charset=utf-8"; charset=windows-1252', windows],
    ['text/html; note="a \\" b; charset=utf-8"; charset=windows-1252', windows],
    ["text/html; charset = windows-1252", windows],
    ["text/html; charset='windows-1252'", windows],
    ['text/html;CHARSET="windows-1252"; note=x', windows],
    ["text/html; my-charset=windows-1252", utf8],
    ["text/html; charset=", utf8],
  ]) {
    assert.equal(await bytes(body, content), "Caf\u00e9 \u20ac", `header: ${content}`);
    const meta = `<meta http-equiv="Content-Type" content='${content.replaceAll("'", "&#39;")}'>`;
    assert.equal(await bytes(meta + body), "Caf\u00e9 \u20ac", `meta: ${content}`);
  }
  // Pages also leave out the semicolon, and browsers read them.
  const loose = '<meta http-equiv="Content-Type" content="text/html charset=windows-1252">';
  assert.equal(await bytes(loose + windows), "Caf\u00e9 \u20ac");
});

test("a byte order mark decides the encoding before the content type and the meta tag", async () => {
  const utf8 = '\xef\xbb\xbf<meta charset="iso-8859-1"><p>Caf\xc3\xa9</p>';
  assert.equal(await bytes(utf8, "text/html; charset=iso-8859-1"), "Café");
  const little = Buffer.from("\ufeff<p>Café</p>", "utf16le");
  assert.equal(await bytes(little.toString("latin1"), "text/html; charset=utf-8"), "Café");
  assert.equal(await bytes(Buffer.from(little).swap16().toString("latin1"), "text/html; charset=utf-8"), "Café");
});

test("an unknown encoding name gives way to the next one", async () => {
  const page = '<meta charset="no-such-name"><meta charset="iso-8859-1"><p>Caf\xe9</p>';
  assert.equal(await bytes(page, "text/html; charset=no-such-name"), "Café");
  assert.equal(await bytes('<meta charset="no-such-name"><p>Caf\xc3\xa9</p>'), "Café");
});

test("only a refused page that is not a PDF may go to a hosted reader", async () => {
  const status = async (code, url = source, headers = {}) => {
    try {
      await fetchPage(url, 5, undefined, async () => new Response("refused", { status: code, headers }));
    } catch (error) {
      assert.ok(error instanceof ReadError);
      assert.equal(error.status, code);
      return error.retry;
    }
    assert.fail("The read should have failed");
  };
  for (const code of [401, 403, 429]) assert.equal(await status(code), "refused");
  for (const code of [400, 404, 410, 500, 503]) assert.equal(await status(code), undefined);
  assert.equal(await status(403, "https://example.org/report.pdf"), undefined);
  assert.equal(await status(403, "https://example.org/Report%2EPDF"), undefined);
  // A byte that is not valid UTF-8 earlier in the path does not hide the suffix.
  assert.equal(await status(403, "https://example.org/files/%E9/report%2Epdf"), undefined);
  assert.equal(await status(403, "https://example.org/files/%E9/report%2E%50%44%46"), undefined);
  assert.equal(await status(403, "https://example.org/files/%E9/report"), "refused");
  assert.equal(await status(403, source, { "content-type": "application/pdf" }), undefined);
  assert.equal(await status(200, source, { "cf-mitigated": "challenge" }), "refused");
  assert.equal(await status(202, source, { "x-amzn-waf-action": "challenge" }), "refused");
  assert.equal(await status(503, source, { "cf-mitigated": "challenge" }), "refused");
  // A PDF address is never refused into a retry, whatever the status or header.
  const challenge = new Headers({ "cf-mitigated": "challenge" });
  assert.equal(isRefusal(200, challenge), true);
  assert.equal(isRefusal(200, new Headers()), false);
  assert.equal(mayRetryRefusal(403, "application/pdf"), false);
  assert.equal(mayRetryRefusal(200, "text/html"), true);
  // A robot check on a PDF address is a failed read, never page text and never a retry.
  assert.equal(
    await status(200, "https://example.org/report.pdf", { "cf-mitigated": "challenge", "content-type": "text/html" }),
    undefined,
  );
  assert.equal(
    await status(200, source, { "x-amzn-waf-action": "captcha", "content-type": "application/pdf" }),
    undefined,
  );
  // A missing page stays missing, whatever header comes with it.
  for (const code of [404, 410]) {
    assert.equal(await status(code, source, { "cf-mitigated": "challenge" }), undefined);
    assert.equal(await status(code, source, { "x-amzn-waf-action": "captcha" }), undefined);
  }
});

test("a refusal is classified from its headers even when its body stalls or breaks", async (t) => {
  const key = "PI_WEB_SOURCES_TIMEOUT_MS";
  const previous = process.env[key];
  process.env[key] = "40";
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  const keepAlive = setTimeout(() => {}, 2_000);
  try {
    const bodies = {
      stalled: (_url, init) =>
        new ReadableStream({
          start(controller) {
            init.signal.addEventListener("abort", () => controller.error(init.signal.reason));
          },
        }),
      broken: () =>
        new ReadableStream({
          pull() {
            throw new Error("connection reset");
          },
        }),
    };
    for (const [name, body] of Object.entries(bodies)) {
      await assert.rejects(
        fetchPage(source, 5, undefined, async (url, init) => new Response(body(url, init), { status: 403 })),
        (error) => {
          assert.ok(error instanceof ReadError, `${name}: ${error}`);
          assert.deepEqual([error.retry, error.status, error.message], ["refused", 403, "HTTP 403"]);
          return true;
        },
      );
    }
    // The caller's own cancellation still wins.
    const caller = new AbortController();
    const reason = new Error("Caller stopped the fixture");
    await assert.rejects(
      fetchPage(source, 5, caller.signal, async () => {
        caller.abort(reason);
        return new Response(
          new ReadableStream({
            pull() {
              throw new Error("connection reset");
            },
          }),
          { status: 403 },
        );
      }),
      (error) => error === reason,
    );
  } finally {
    clearTimeout(keepAlive);
  }
});
