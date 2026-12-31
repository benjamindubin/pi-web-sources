import { parseHTML } from "linkedom";
import { parse, serialize } from "parse5";
import { fetch } from "undici";
import { clip } from "./text.ts";
import { ProxyBlockedError, type Request, readBody, readPublic, withNetworkTimeout } from "./transport.ts";
import { own } from "./untrusted-fence.ts";

export type Page = {
  url: string;
  title: string;
  text: string;
  pdf?: { total: number; extracted: number };
  /** The site sent only a part of the page. `start` and `end` say which of its edges is missing. */
  partial?: { start: boolean; end: boolean };
  /** An address on the way to the page was a PDF's, so no hosted reader may be asked. */
  viaPdf?: true;
  /** The text of the page's body, when the main part leaves some of it out. */
  body?: string;
  /** The parts of `text` between the marks for what is left out, when there is more than one. */
  pieces?: string[];
};
export const defaultPdfMaxPages = 500;

/** A direct read that failed. `retry` says why a hosted reader may be asked for the page. */
export class ReadError extends Error {
  readonly retry: "refused" | "proxy-blocked" | "extraction" | undefined;
  readonly status: number | undefined;
  constructor(message: string, retry?: "refused" | "proxy-blocked" | "extraction", status?: number) {
    super(message);
    this.retry = retry;
    this.status = status;
  }
}
const refusals = new Set([401, 403, 429]);
const missing = new Set([404, 410]);

/**
 * A PDF address: the path ends in .pdf once each percent-escape of an ASCII character is decoded.
 * A PDF is read locally or not at all, so no hosted reader is asked once a read came by such an address.
 */
export function isPdfUrl(raw: string | URL): boolean {
  const path = new URL(raw).pathname.replace(/%([0-7][\da-f])/gi, (_escape, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
  return path.toLowerCase().endsWith(".pdf");
}

/**
 * Whether the site refused the read, decided from the status line and headers alone: one of three
 * statuses, or the header two content networks set on a robot check. A refused response is never
 * page text, whatever its status.
 */
export function isRefusal(status: number, headers: { get(name: string): string | null }): boolean {
  const waf = headers.get("x-amzn-waf-action")?.toLowerCase();
  return (
    refusals.has(status) ||
    headers.get("cf-mitigated")?.toLowerCase() === "challenge" ||
    waf === "challenge" ||
    waf === "captcha"
  );
}

/** Whether a hosted reader may be asked for a refused page. A missing page and a PDF never go. */
export function mayRetryRefusal(status: number, type: string): boolean {
  return !missing.has(status) && type !== "application/pdf";
}

const blocks =
  "p,div,h1,h2,h3,h4,h5,h6,li,dt,dd,pre,blockquote,td,th,caption,figcaption,section,article,main,header,footer,nav,aside,details,summary,address,br,hr";

/** Set each block of a page apart with an empty line, and a heading in a span from the span that follows it. */
function separate(document: Document): void {
  for (const element of document.body.querySelectorAll(blocks)) {
    element.before("\n\n");
    element.after("\n\n");
  }
  // Law sites write a heading and its sentence as two spans without a space, and a style sheet sets them apart. Only a
  // span whose class names a heading counts, and only before a capital in a span that is none, because sites also divide
  // a name or a word, such as "Black" and "Rock Inc.", or "Non" and "binding".
  for (const heading of document.body.querySelectorAll("span[class*=heading]")) {
    const [last, next] = [heading.lastChild, heading.nextSibling];
    if (next?.nodeName !== "SPAN" || last?.nodeType !== 3 || next.firstChild?.nodeType !== 3) continue;
    if ((next as Element).matches("[class*=heading]")) continue;
    if (/\p{Ll}\.?$/u.test(last.textContent ?? "") && /^\p{Lu}/u.test(next.firstChild.textContent ?? ""))
      heading.after(" ");
  }
}

const tidy = (text: string) => text.trim().replace(/\n(?:[ \t]*\n){2,}/g, "\n\n");
const textOf = (root: Element) => tidy(root.textContent ?? "");
const mainPart = "main, [role=main]";

/**
 * Whether the page's own markup hides an element. Any declaration that hides it counts, also one that a later one
 * overrides. Text that a style sheet or a script hides cannot be recognized without a browser.
 */
function isHidden(element: Element): boolean {
  const style = (element.getAttribute("style") ?? "").replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
  return (
    element.matches("[hidden], [aria-hidden=true]") ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*(?:hidden|collapse))\b/i.test(style)
  );
}

export function extractHtml(body: string, url: URL): Pick<Page, "title" | "text" | "body" | "pieces"> {
  // HTML lets a page omit its html, head and body tags. Build the tree as a browser does first,
  // so a fragment, bare text and a page with implied tags all arrive with a head and a body.
  const { document } = parseHTML(serialize(parse(body)));
  // The page's title is the first title element that is a child of the head. No title element is
  // page text, wherever it sits.
  const title =
    [...document.head.children].find((element) => element.tagName === "TITLE")?.textContent?.trim() || url.hostname;
  // A hidden element's text is not page text. The html, head and body elements stay in the tree,
  // because the rest of extraction needs them, so a hidden root or body loses its content instead.
  const noText = "script, style, noscript, template, title";
  const frame = new Set<unknown>([document.documentElement, document.head, document.body]);
  for (const element of document.querySelectorAll("*")) {
    if (!frame.has(element) && (element.matches(noText) || isHidden(element))) element.remove();
  }
  if (isHidden(document.documentElement) || isHidden(document.body)) document.body.replaceChildren();
  separate(document);
  const whole = textOf(document.body);
  // Take all of the main part. A guess at the article in it can drop the text that matters: on a page with a short law
  // and long notes, such a guess kept only the notes. Menus and the site's footer are no part of it.
  const mains = [...document.querySelectorAll(mainPart)].filter(
    (element) => !element.parentElement?.closest(mainPart) && textOf(element),
  );
  const parts = mains.length ? mains : [document.body];
  // A NUL cannot come from a page, because the parser replaces it.
  for (const element of parts.flatMap((part) => [
    ...part.querySelectorAll("nav, [role=navigation], [role=contentinfo], footer"),
  ])) {
    if (element.tagName === "FOOTER" && element.parentElement?.closest(`${mainPart}, article, blockquote`)) continue;
    if (textOf(element)) element.before("\0");
    element.remove();
  }
  // Where something inside the text is left out, and between two main parts, an ellipsis stands, so that no new sentence
  // arises.
  const pieces = parts
    .flatMap((part) => (part.textContent ?? "").split("\0"))
    .map(tidy)
    .filter(Boolean);
  const text = pieces.join("\n\n\u2026\n\n") || whole;
  return { title, text, ...(whole === text ? {} : { body: whole }), ...(pieces.length > 1 ? { pieces } : {}) };
}

/** The encoding a byte order mark names. */
function markedEncoding(bytes: Uint8Array): string | undefined {
  const mark = Buffer.from(bytes.subarray(0, 3)).toString("hex");
  if (mark === "efbbbf") return "utf-8";
  if (mark.startsWith("feff")) return "utf-16be";
  return mark.startsWith("fffe") ? "utf-16le" : undefined;
}

/**
 * The encoding that a content type names in its own charset parameter, in a header or a meta tag. White space around
 * the equals sign and single quotes are not valid there, but sites write them. Several types together name none.
 */
function namedEncoding(contentType: string): string | undefined {
  if (contentType.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, "").includes(",")) return undefined;
  const parameter = /(?<=[;\s])([^\s;="']+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"?|'([^']*)'?|([^\s;]*))/g;
  for (const [, name, double, single, bare] of contentType.matchAll(parameter)) {
    if (name.toLowerCase() === "charset") return double ?? single ?? bare;
  }
}

/** The encodings that meta tags in the first 1024 bytes name, in order. */
function metaEncodings(bytes: Uint8Array): string[] {
  const start = parse(new TextDecoder("latin1").decode(bytes.subarray(0, 1024)), { scriptingEnabled: false });
  const { document } = parseHTML(serialize(start));
  return [...document.querySelectorAll("meta")].flatMap((meta) => {
    const content = meta.getAttribute("http-equiv")?.toLowerCase() === "content-type" && meta.getAttribute("content");
    const name = meta.getAttribute("charset") ?? namedEncoding(content || "");
    // A tag that could be read byte by byte is not in UTF-16, so the HTML standard reads such a page as UTF-8.
    return name ? [/^\s*utf-16/i.test(name) ? "utf-8" : name] : [];
  });
}

/** Windows-1252 from 0x80 to 0x9f. Five of these bytes stand for no character and stay as they are. */
const windowsExtras =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/**
 * Decode text in the order of the HTML standard: the byte order mark, the content type, the page's
 * meta tag, then UTF-8. A name that no decoder knows gives way to the next.
 */
function decodeText(bytes: Uint8Array, contentType: string, isHtml: boolean): string {
  for (const name of [markedEncoding(bytes), namedEncoding(contentType), ...(isHtml ? metaEncodings(bytes) : [])]) {
    if (!name) continue;
    try {
      const decoder = new TextDecoder(name);
      const text = decoder.decode(bytes);
      // Node 22.19 leaves the characters that Windows adds to Latin-1 undecoded, such as "€" and curly quotation marks.
      return decoder.encoding === "windows-1252"
        ? text.replace(/[\x80-\x9f]/g, (character) => windowsExtras[character.charCodeAt(0) - 0x80])
        : text;
    } catch {
      /* Try the next name. */
    }
  }
  return new TextDecoder().decode(bytes);
}

type PdfText = { str: string; hasEOL: boolean; width: number; transform: number[]; fontName: string };

/**
 * What stands between two texts when the library marked nothing there. It ends a text wherever the font changes, so
 * most such texts touch. It also marks nothing where the drawing goes back along the line, or in and out of a form.
 */
function unmarkedGap(before: PdfText, after: PdfText): "" | " " | "\n" {
  const [a, b, c, d, x, y] = before.transform;
  const size = Math.max(Math.hypot(c, d), Math.hypot(after.transform[2], after.transform[3]));
  const along = Math.hypot(a, b);
  const [right, up] = [after.transform[4] - x, after.transform[5] - y];
  if (Math.abs(right * b - up * a) / along > size) return "\n";
  const start = (right * a + up * b) / along;
  const gap = start - before.width;
  // A letter drawn over an accent goes back too, but not past the start of the text that holds the accent.
  return gap > 0.15 * size || (gap < -0.2 * size && start < 0.1 * size) ? " " : "";
}

function joinPdfText(items: PdfText[], isVertical: (fontName: string) => boolean): string {
  let text = "";
  // The text before this one, unless white space already follows it.
  let last: PdfText | undefined;
  for (const item of items) {
    if (last && /^\S/.test(item.str) && !isVertical(last.fontName)) text += unmarkedGap(last, item);
    text += item.str + (item.hasEOL ? "\n" : "");
    if (item.hasEOL || /\s$/.test(item.str)) last = undefined;
    else if (item.str) last = item;
  }
  return text.trim();
}

export async function extractPdf(bytes: Uint8Array, maxPages: number, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const { getDocumentProxy } = await import("unpdf");
  const document = await getDocumentProxy(bytes, { verbosity: 0, useSystemFonts: false });
  try {
    const total = document.numPages;
    const extracted = Math.min(total, maxPages);
    const pages = [];
    for (let i = 1; i <= extracted; i++) {
      const page = await document.getPage(i);
      try {
        const { items, styles } = await page.getTextContent();
        signal?.throwIfAborted();
        const texts = items.filter((item): item is Extract<typeof item, PdfText> => "str" in item);
        pages.push(joinPdfText(texts, (name) => styles[name]?.vertical ?? false));
      } finally {
        page.cleanup();
      }
    }
    return { text: pages.join("\n\n"), total, extracted };
  } finally {
    await document.loadingTask.destroy();
  }
}

/** The edges of the page that a partial reply lacks. Both do when the site does not say which part it sent. */
function missingEdges(range: string | null): { start: boolean; end: boolean } {
  const [, first, last, total] = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(range?.trim() ?? "") ?? [];
  return { start: first === undefined || Number(first) > 0, end: Number(last) + 1 !== Number(total) };
}

export async function fetchPage(
  input: string,
  maxPdfPages: number,
  signal?: AbortSignal,
  request: Request = fetch,
): Promise<Page> {
  let viaPdf = false;
  const noting: Request = (url, init) => {
    viaPdf ||= isPdfUrl(url);
    return request(url, init);
  };
  // Set as soon as the headers classify a failed response. It outlives a body that stalls or breaks.
  let failed: ReadError | undefined;
  const page = await withNetworkTimeout(signal, (networkSignal) =>
    readPublic(
      input,
      networkSignal,
      async (response, url) => {
        const contentType = response.headers.get("content-type") ?? "";
        const type = contentType.split(";")[0].trim().toLowerCase();
        const refused = isRefusal(response.status, response.headers);
        if (!response.ok || refused) {
          const retry = refused && !viaPdf && mayRetryRefusal(response.status, type) ? "refused" : undefined;
          failed = own(new ReadError(`HTTP ${response.status}`, retry, response.status));
          // Read only the first error chunk. The caller fences the server's text.
          const reader = response.body?.getReader();
          if (reader) {
            try {
              const body = clip(new TextDecoder().decode((await reader.read()).value), 300);
              if (body) failed = new ReadError(`HTTP ${response.status}: ${body}`, retry, response.status);
            } finally {
              await reader.cancel();
            }
          }
          throw failed;
        }
        const pdf = type === "application/pdf" || ((!type || type === "application/octet-stream") && isPdfUrl(url));
        const json = type === "application/json" || type.endsWith("+json");
        if (!pdf && type && !type.startsWith("text/") && type !== "application/xhtml+xml" && !json) {
          throw own(new Error("Use a public text, HTML, JSON, or PDF URL."));
        }
        const part = response.status === 206 ? { partial: missingEdges(response.headers.get("content-range")) } : {};
        return { url, pdf, type, contentType, part, bytes: await readBody(response) };
      },
      noting,
    ),
  ).catch((error) => {
    signal?.throwIfAborted();
    if (!failed && error instanceof ProxyBlockedError) {
      throw own(new ReadError(error.message, viaPdf ? undefined : "proxy-blocked", error.status));
    }
    throw failed ?? error;
  });
  signal?.throwIfAborted();
  const { url, pdf, type, contentType, part, bytes } = page;
  if (pdf) {
    const { text, total, extracted } = await extractPdf(bytes, maxPdfPages, signal);
    const title = url.pathname.split("/").at(-1) || url.hostname;
    return { url: url.href, title, text, pdf: { total, extracted }, ...part };
  }
  const way = viaPdf ? { viaPdf: true as const } : {};
  const isHtml = type === "text/html" || type === "application/xhtml+xml";
  const body = decodeText(bytes, contentType, isHtml);
  if (!isHtml) return { url: url.href, title: url.hostname, text: body, ...part, ...way };
  try {
    return { url: url.href, ...extractHtml(body, url), ...part, ...way };
  } catch (error) {
    throw new ReadError(
      `Local extraction failed: ${error instanceof Error ? error.message : String(error)}`,
      viaPdf ? undefined : "extraction",
    );
  }
}
