import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext, SessionEntry, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { type Static, type TObject, Type } from "typebox";
import { excerptGap, type HostedPage, type HostedProvider, ProviderError, readHosted } from "./lib/hosted.ts";
import { defaultPdfMaxPages, fetchPage, type Page, ReadError } from "./lib/page.ts";
import { type SearchHit, type SearchProvider, searchOrder, searchProviders, searchWeb } from "./lib/search.ts";
import { clip, findPassage, findText, hasRefused, normalize, wholeCut } from "./lib/text.ts";
import { publicUrl } from "./lib/transport.ts";
import { fenceUntrusted, isOwn, own } from "./lib/untrusted-fence.ts";

/** The most characters of saved text to show at a time, titles and addresses included. */
const inlineChars = 30_000;
const text = (value: string) => ({ type: "text" as const, text: value });
/** A tool's answer: this package's own message, and text from elsewhere up to the display size inside the fence. */
function result(message: string, data = "") {
  const shown = clip(data, inlineChars);
  const cut = shown.length < data.length ? "\nThe text shown is cut." : "";
  return { content: [text(`${message}${cut}${data && `\n\n${fenceUntrusted(shown)}`}`)], details: {} };
}
/** A result that Pi marks as an error, for the model and for a person. */
const failure = (message: string, data?: string) => ({ ...result(message, data), isError: true });
const positive = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const nonnegative = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const providerSchema = Type.Optional(Type.Union(searchProviders.map((name) => Type.Literal(name))));
/** The hosted readers a failed direct read tries, in order. */
const readOrder: readonly HostedProvider[] = ["parallel", "exa"];
type ReadPage = Page &
  Pick<HostedPage, "excerpts" | "cut"> & {
    route?: HostedProvider;
    reason?: string;
    acquired?: string;
    skipped?: string[];
  };
/** Say what failed, with the causes. A network failure's own message says only that the fetch failed. */
function errorText(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const causes = error instanceof AggregateError ? error.errors : error.cause === undefined ? [] : [error.cause];
  return [error.message, ...causes.map(errorText)].filter(Boolean).join(": ");
}
type Line = { text: string; own: boolean };
const line = (error: unknown, label = ""): Line => ({ text: `${label}${errorText(error)}`, own: isOwn(error) });
/** Several failures together, one line each. */
class Failures extends Error {
  readonly lines: Line[];
  constructor(lines: Line[]) {
    super(lines.map((entry) => entry.text).join("\n"));
    this.lines = lines;
  }
}
/** Every route returned no page text. */
class NoText extends Failures {}
/** The lines that this package wrote, and apart from them the lines that hold text from elsewhere. */
function splitFailure(error: unknown): { said: string[]; outside: string[] } {
  const lines = error instanceof Failures ? error.lines : [line(error)];
  const texts = (own: boolean) => lines.filter((entry) => entry.own === own).map((entry) => entry.text);
  return { said: texts(true), outside: texts(false) };
}
const object = <T extends Parameters<typeof Type.Object>[0]>(fields: T) =>
  Type.Object(fields, { additionalProperties: false });
type Saved = { kind: "search" | "page"; hits: (SearchHit & Partial<ReadPage>)[] };
/** A saved entry as one text. Every offset counts from its start, so a very long title can be read on, too. */
const describe = ({ url, title, text }: SearchHit) => `${title}\n${url}\n${text}`;

/** Show entries up to the display size, and say how to read on. */
function showEntries(hits: SearchHit[]): { shown: string; next: string } {
  let shown = "";
  for (const [index, hit] of hits.entries()) {
    const entry = describe(hit);
    const gap = index ? "\n\n" : "";
    const part = clip(entry, Math.max(0, inlineChars - shown.length - gap.length));
    if (part) shown += gap + part;
    if (part.length === entry.length) continue;
    const place = hits.length > 1 ? `urlIndex ${index}, ` : "";
    const later = index + 1 < hits.length ? `, and then from urlIndex ${index + 1} on` : "";
    const search = `get_search_content({responseId, ${hits.length > 1 ? `urlIndex: ${index}, ` : ""}findText})`;
    return {
      shown,
      next: `\nTo find words in the rest, call ${search}. To read on, call it at ${place}offset ${part.length}${later}.`,
    };
  }
  return { shown, next: "" };
}

/** Show a passage under its page's title and address. The title gives way first when they do not all fit. */
function showPassage({ url, title }: SearchHit, excerpt: string): { shown: string; next: string } {
  const room = Math.max(0, inlineChars - excerpt.length - url.length - 2);
  const whole = describe({ url, title, text: excerpt });
  if (whole.length <= inlineChars) return { shown: whole, next: "" };
  return {
    shown: clip(describe({ url, title: clip(title, room), text: excerpt }), inlineChars),
    next: "\nThe text shown is cut. Read all of it with get_search_content at offset 0.",
  };
}

function getProviders(value: SearchProvider | undefined): readonly SearchProvider[] {
  const named = value ?? process.env.PI_WEB_SOURCES_SEARCH_PROVIDER;
  if (named === undefined) return searchOrder;
  if (!(searchProviders as readonly string[]).includes(named)) {
    throw own(new Error("Set PI_WEB_SOURCES_SEARCH_PROVIDER to exa, parallel, duckduckgo, or wikipedia."));
  }
  return [named as SearchProvider];
}

function copyDate(acquired: string | undefined): string {
  const date = acquired === undefined ? undefined : new Date(acquired);
  if (!date || Number.isNaN(date.getTime())) return "Hosted copy.";
  return `Hosted copy from ${date.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "UTC" })}.`;
}
const routeNote = (page: ReadPage) =>
  page.route
    ? `\nRoute: ${page.route}. ${page.reason} ${copyDate(page.acquired)} It can lag the live page.${page.skipped?.length ? `\nNot used: ${page.skipped.join(", ")}` : ""}`
    : "";

const outsideNote =
  "\nSome text of the page, such as menus or a footer, is left out here. source_check searches it too.";

/** Say when the text is less than the page. */
const coverageNote = (page: Partial<ReadPage>) =>
  [
    page.partial && "\nThe site sent only a part of the page (HTTP 206).",
    page.excerpts && "\nOnly excerpts of the page were available, not its whole text.",
    page.cut && "\nThe copy is as long as the most that was asked for, so the page may be cut.",
  ]
    .filter(Boolean)
    .join("");

/** Say how a match differs from the quotation. */
const matchNote = ({ joined, differs }: { joined: boolean; differs: boolean }) =>
  [
    joined &&
      "\nThe match joins a word that the PDF divides with a hyphen at a line end, so it is not letter for letter.",
    differs && "\nThe match differs from the quotation in the form of quotation marks, apostrophes or hyphens.",
  ]
    .filter(Boolean)
    .join("");

const refusedNote =
  "The text has these words, but one end of the passage touches something that can belong to it, such as the rest of a word, an amount or a citation, or a place where the text is cut off. Read the page, and quote more of it.";

/** Look for a quotation in a page's text, and then in what stands outside its main part. */
function checkPage(page: ReadPage, quote: string) {
  const find = (text: string, missing: { start?: boolean; end?: boolean }) =>
    findPassage(text, quote, { pdf: page.pdf !== undefined, missing });
  const edges = { start: page.partial?.start, end: page.partial?.end || page.cut };
  // A piece of the main part can end where a left-out part goes on with the same word, so a match must also stand in
  // the text of the whole body.
  const inBody = page.body === undefined ? undefined : find(page.body, edges);
  if (page.body === undefined || inBody) {
    // Words from two excerpts, or from both sides of a left-out part, do not stand together on the page, so each piece is
    // searched alone. An excerpt can begin and end anywhere, also inside a word.
    const pieces = page.excerpts ? page.text.split(excerptGap) : (page.pieces ?? [page.text]);
    for (const [at, text] of pieces.entries()) {
      const found = find(
        text,
        page.excerpts
          ? { start: true, end: true }
          : { start: at === 0 && edges.start, end: at === pieces.length - 1 && edges.end },
      );
      if (found) return { excerpt: found.excerpt, page: { ...page, pieces: undefined }, note: matchNote(found) };
    }
  }
  if (!inBody || page.body === undefined) return undefined;
  const note = `\nFound in the whole text of the page's body, not in the part that WebFetch shows. Read it on the page, because a style sheet can hide it.${matchNote(inBody)}`;
  return { excerpt: inBody.excerpt, page: { ...page, text: page.body, body: undefined, pieces: undefined }, note };
}

function pdfLimit(override: number | undefined): number {
  const configured = process.env.PI_WEB_SOURCES_PDF_MAX_PAGES;
  const limit = override ?? (configured === undefined ? defaultPdfMaxPages : Number(configured));
  if (!Number.isSafeInteger(limit) || limit < 1) throw own(new Error("Use a positive integer for the PDF page limit."));
  return limit;
}

export default function webSources(pi: ExtensionAPI) {
  registerWebSources(pi, { fetchPage, searchWeb, readHosted });
}

export function registerWebSources(
  pi: ExtensionAPI,
  services: { fetchPage: typeof fetchPage; searchWeb: typeof searchWeb; readHosted: typeof readHosted },
) {
  const tools: ToolDefinition[] = [];
  let active: { id: string; entries: Map<string, Saved> } | undefined;
  function runEntries(ctx: ExtensionContext) {
    const id = ctx.sessionManager.getSessionId();
    if (active?.id !== id) active = { id, entries: new Map() };
    return active.entries;
  }

  // Try each provider in order until one returns results.
  async function search(query: string, named: SearchProvider | undefined, signal?: AbortSignal) {
    const order = getProviders(named);
    const skipped: string[] = [];
    const details: Line[] = [];
    let failed = false;
    for (const provider of order) {
      signal?.throwIfAborted();
      try {
        const hits = await services.searchWeb(query, provider, process.env.PI_WEB_SOURCES_SEARCH_PROXY, signal);
        if (hits.length) return { provider, hits, skipped };
        skipped.push(`${provider} (no results)`);
        details.push({ text: `${provider}: no results`, own: true });
      } catch (error) {
        signal?.throwIfAborted();
        if (order.length === 1) throw error;
        failed = true;
        skipped.push(`${provider} (${error instanceof ProviderError ? error.brief : "error"})`);
        details.push(line(error, `${provider}: `));
      }
    }
    if (failed) throw new Failures(details);
    return { provider: undefined, hits: [], skipped: order };
  }

  // Read directly. A refused, unparsed or empty page goes to each hosted reader in turn.
  async function readPage(input: string, maxPdfPages: number, signal?: AbortSignal): Promise<ReadPage> {
    let reason: string;
    let direct: Line;
    let empty = false;
    try {
      const page = await services.fetchPage(input, maxPdfPages, signal);
      if (page.pdf || page.text.trim()) return page;
      reason = "The direct read returned no page text.";
      direct = { text: "Direct read: no page text", own: true };
      if (page.viaPdf) throw new NoText([direct]);
      empty = true;
    } catch (error) {
      signal?.throwIfAborted();
      if (!(error instanceof ReadError) || !error.retry) throw error;
      reason =
        error.retry === "refused"
          ? `The site refused the direct read (HTTP ${error.status}).`
          : error.retry === "proxy-blocked"
            ? "The proxy blocked the direct read."
            : "Local extraction failed.";
      direct = line(error, "Direct read: ");
    }
    // A redirect can lead to an address with a one-time code in it, so a reader gets the address that was given.
    const target = publicUrl(input).href;
    const details = [direct];
    const skipped: string[] = [];
    for (const route of readOrder) {
      signal?.throwIfAborted();
      try {
        const copy = await services.readHosted(route, target, signal);
        if (copy.text.trim()) {
          return {
            url: target,
            title: copy.title || new URL(target).hostname,
            text: copy.text,
            route,
            reason,
            acquired: copy.acquired,
            excerpts: copy.excerpts,
            cut: copy.cut,
            skipped,
          };
        }
        skipped.push(`${route} (no page text)`);
        details.push({ text: `${route}: no page text`, own: true });
      } catch (error) {
        signal?.throwIfAborted();
        if (!(error instanceof ProviderError && error.brief === "no page text")) empty = false;
        skipped.push(`${route} (${error instanceof ProviderError ? error.brief : "error"})`);
        details.push(line(error, `${route}: `));
      }
    }
    throw empty ? new NoText(details) : new Failures(details);
  }

  function register<S extends TObject>(
    name: string,
    description: string,
    parameters: S,
    execute: (
      args: Static<S>,
      save: (kind: Saved["kind"], hits: Saved["hits"]) => string,
      entries: Map<string, Saved>,
      signal?: AbortSignal,
    ) => Promise<ReturnType<typeof result>>,
    promptGuidelines?: string[],
  ) {
    const tool: ToolDefinition<S> = {
      name,
      label: name,
      description,
      ...(promptGuidelines ? { promptGuidelines } : {}),
      parameters,
      async execute(_call, args, signal, _update, ctx) {
        signal?.throwIfAborted();
        // Also enforce field names when the caller bypasses the model schema.
        if (Object.keys(args).some((key) => !Object.hasOwn(parameters.properties, key))) {
          return failure("Unexpected input field. Use the fields in the tool schema.");
        }
        const entries = runEntries(ctx);
        const save = (kind: Saved["kind"], hits: Saved["hits"]) => {
          signal?.throwIfAborted();
          const id = randomUUID();
          entries.set(id, { kind, hits });
          return id;
        };
        try {
          const answer = await execute(args, save, entries, signal);
          signal?.throwIfAborted();
          return answer;
        } catch (error) {
          signal?.throwIfAborted();
          const { said, outside } = splitFailure(error);
          return failure([`${name} failed.`, ...said].join("\n"), outside.join("\n"));
        }
      },
    };
    tools.push(tool as unknown as ToolDefinition);
  }

  register(
    "WebSearch",
    "Find public sources. Sends the query to a public search provider, so never pass confidential, private, or secret terms. Results contain search snippets, not verified quotations.",
    object({
      query: Type.String({ description: "Public search query safe to disclose to a public search provider" }),
      provider: providerSchema,
    }),
    async ({ query, provider }, save, _entries, signal) => {
      const found = await search(query, provider, signal);
      if (!found.provider) return result(`No public results from ${found.skipped.join(", ")}.`);
      const skipped = found.skipped.length ? `\nNot used: ${found.skipped.join(", ")}` : "";
      const { shown, next } = showEntries(found.hits);
      return result(`Provider: ${found.provider}${skipped}\nResponse ID: ${save("search", found.hits)}${next}`, shown);
    },
    [
      "WebSearch sends queries to external public search providers. Never include confidential, private, or secret terms in a WebSearch query.",
    ],
  );

  register(
    "WebFetch",
    "Read an exact public URL supplied by the user or returned by a tool in this run. Never guess or construct a URL from a title or reference number. A failed or empty direct read may send the URL to a hosted reader, so never pass private or secret-bearing URLs. Saves extracted text in this run for get_search_content.",
    object({
      url: Type.String({ description: "Exact public HTTP or HTTPS URL supplied by the user or returned by a tool" }),
      maxPdfPages: Type.Optional(positive),
    }),
    async ({ url, maxPdfPages }, save, _entries, signal) => {
      const page = await readPage(url, pdfLimit(maxPdfPages), signal);
      const id = save("page", [{ ...page, body: undefined, pieces: undefined }]);
      const pdf = page.pdf ? `\nPDF pages extracted: ${page.pdf.extracted} of ${page.pdf.total}.` : "";
      const { shown, next } = showEntries([page]);
      return result(
        `Response ID: ${id}${routeNote(page)}${coverageNote(page)}${page.body === undefined ? "" : outsideNote}${pdf}${next}`,
        shown,
      );
    },
    [
      "Use WebFetch only with an exact public URL supplied by the user or returned by a tool in this run. Never guess or construct a URL from a title, citation, or reference number: use WebSearch first.",
      "WebFetch may send a failed or empty direct read to a hosted reader. Never pass a private, unlisted, or secret-bearing URL to WebFetch.",
    ],
  );

  register(
    "source_check",
    "Find a verbatim passage on a public page. Without a URL, the claim is sent to a public search provider to find candidate pages, so never pass confidential, private, or secret terms. A failed or empty direct read may send the URL to a hosted reader, so never pass private, unlisted, or secret-bearing URLs. A match locates evidence. It does not decide whether the claim is true.",
    object({
      claim: Type.String({
        description: "Claim to check. Without a URL, it is sent to a public search provider.",
      }),
      passage: Type.Optional(Type.String({ description: "Expected quotation. Defaults to the claim text." })),
      url: Type.Optional(
        Type.String({
          description:
            "Public source URL, safe to disclose to a hosted reader. When omitted, search for candidate pages.",
        }),
      ),
      provider: providerSchema,
    }),
    async ({ claim, passage, url, provider }, save, _entries, signal) => {
      const quote = passage ?? claim;
      if (!normalize(quote)) return result("missing-evidence: Give a claim or an expected quotation.");
      const urls = url !== undefined ? [url] : (await search(claim, provider, signal)).hits.map((hit) => hit.url);
      if (!urls.length)
        return result("missing-evidence: Search returned no candidate pages. The claim remains unverified.");
      const maxPages = pdfLimit(undefined);
      // What this package found on each page stands outside the fence. Its address and any text from it stand inside.
      const verdicts: string[] = [];
      const sources: string[] = [];
      let hasRead = false;
      for (const candidate of new Set(urls)) {
        const label = `Page ${verdicts.length + 1}: `;
        try {
          const page = await readPage(candidate, maxPages, signal);
          hasRead = true;
          const found = checkPage(page, quote);
          const pdf = page.pdf ? ` PDF pages extracted: ${page.pdf.extracted} of ${page.pdf.total}.` : "";
          const notes = `${routeNote(page)}${coverageNote(page)}`;
          if (found) {
            const { shown, next } = showPassage(page, found.excerpt);
            return result(
              `passage-found: Review the citation in context.${pdf}${found.note}\nResponse ID: ${save("page", [found.page])}${notes}${next}`,
              shown,
            );
          }
          const missing = normalize(page.text) ? "Passage not found in extracted text." : "No extractable text.";
          const parts = page.excerpts ? page.text.split(excerptGap) : [page.body ?? page.text];
          const refused = parts.some((text) => hasRefused(text, quote, page.pdf !== undefined))
            ? `\n${refusedNote}`
            : "";
          verdicts.push(`${label}${missing}${pdf}${refused}${notes}`);
          sources.push(`${label}${page.url}`);
        } catch (error) {
          signal?.throwIfAborted();
          const { said, outside } = splitFailure(error);
          verdicts.push(
            `${label}${error instanceof NoText ? "No extractable text." : ["Fetch failed.", ...said].join(" ")}`,
          );
          sources.push([`${label}${candidate}`, ...(error instanceof NoText ? [] : outside)].join("\n"));
        }
      }
      const [answer, summary] = hasRead
        ? [result, "missing-evidence: No matching passage was verified."]
        : [failure, "source_check failed.\nNo page could be read."];
      return answer([`${summary} The claim remains unverified.`, ...verdicts].join("\n"), sources.join("\n\n"));
    },
    [
      "Without a URL, source_check sends the claim to external public search providers. Never include confidential, private, or secret terms in the claim. Pass the URL when you know the page.",
      "source_check may send a failed or empty direct read to a hosted reader. Never pass a private, unlisted, or secret-bearing URL to source_check.",
    ],
  );

  register(
    "get_search_content",
    "Read saved text from this run without a network request. Use findText to locate a passage.",
    object({
      responseId: Type.String({ description: "Response ID from an earlier tool reply in this run" }),
      urlIndex: Type.Optional(Type.Integer({ ...nonnegative, description: "Result index starting at zero" })),
      offset: Type.Optional(Type.Integer({ ...nonnegative, description: "Start at this character offset" })),
      findText: Type.Optional(Type.String({ description: "Find text without matching case" })),
    }),
    async ({ responseId, urlIndex = 0, offset = 0, findText: wanted }, _save, entries) => {
      const saved = entries.get(responseId);
      const hit = saved?.hits[urlIndex];
      if (!hit) return failure("No saved content for that ID and index in this run.");
      const entry = describe(hit);
      const body = entry.length - hit.text.length;
      if (offset > entry.length) return failure("The offset is past the end of the saved text.");
      const from = wholeCut(entry, offset);
      // Look in the text only, not in the title or the address.
      const floor = Math.max(from, body);
      let at = floor;
      let match: ReturnType<typeof findText>;
      if (wanted) {
        const text = entry.slice(floor);
        // A search provider also joins separate parts of a page.
        for (const part of hit.excerpts || saved.kind === "search" ? text.split(excerptGap) : [text]) {
          match = findText(part, wanted);
          if (match) break;
          at += part.length + excerptGap.length;
        }
        if (!match) return result(`No matching passage in the saved text.${coverageNote(hit)}`);
        at += match.index;
      }
      const start = match ? wholeCut(entry, Math.max(floor, at - 200)) : from;
      // Repeat the title and the address above a later part, unless they would take most of the room.
      const above = start >= body && body < inlineChars / 2 ? entry.slice(0, body) : "";
      const wantedEnd = match ? Math.min(entry.length, at + match.length + 200) : entry.length;
      const end = wholeCut(entry, Math.min(wantedEnd, start + inlineChars - above.length));
      const next = end < wholeCut(entry, wantedEnd) ? ` Read more at offset ${end}.` : "";
      const format = saved.kind === "search" ? "Saved search snippet, not page text." : "Saved page text.";
      const position = match ? ` Match at offset ${at}.` : "";
      return result(`${format}${position}${next}${coverageNote(hit)}`, `${above}${entry.slice(start, end)}`);
    },
  );

  // Not while Pi loads its extensions: Pi does not start when two of them then add a tool of the same name.
  let added = false;
  pi.on("session_start", (event, ctx: ExtensionContext) => {
    if (added) return;
    const taken = pi.getAllTools().filter((other) => tools.some((tool) => tool.name === other.name));
    const free = tools.filter((tool) => !taken.some((other) => other.name === tool.name));
    // The other three save what they find for get_search_content, and another package's tool does not know those IDs.
    const works = free.length > 1 && free.some((tool) => tool.name === "get_search_content");
    if (taken.length) ctx.ui.notify(takenNotice(works ? "webToolsLeftOut" : "webToolsOff", taken), "warning");
    if (!works) return;
    added = true;
    // Pi turns a late tool on, even one that the person switched off in this session. With defaultActive false, it
    // turns on a tool that the session knows only when it was on there.
    const restored = restoredTools(pi, ctx, event.reason === "reload");
    for (const tool of free) pi.registerTool(restored.has(tool.name) ? { ...tool, defaultActive: false } : tool);
    const known = ctx.sessionManager.getBranch().flatMap(addedTools);
    const active = pi.getActiveTools();
    const first = free.map(({ name }) => name).filter((name) => active.includes(name) && !known.includes(name));
    if (first.length) pi.appendEntry(ADDED, { tools: first });
  });
}

/** The entry that names in a session the tools that this package turned on. Pi names them only with the first request. */
const ADDED = "pi-web-sources-tools-added";

/** The names in such an entry, and none for every other one. */
const addedTools = (entry: SessionEntry): string[] =>
  entry.type === "custom" && entry.customType === ADDED ? ((entry.data as { tools: string[] }).tools ?? []) : [];

/**
 * The tools of this session for which Pi itself knows whether they were on. Pi turns every other late tool on, and so it
 * does with all of them when it did not restore the session's tools.
 */
function restoredTools(pi: ExtensionAPI, ctx: ExtensionContext, reload: boolean): Set<string> {
  const mentioned = new Set<string>();
  const on = new Set<string>();
  // A tool that was there, and that a later request went out without: the person had switched it off before.
  const added = new Set<string>();
  for (const entry of ctx.sessionManager.getBranch()) {
    for (const name of addedTools(entry)) added.add(name);
    if (entry.type !== "message" || entry.message.role !== "system") continue;
    for (const name of added) mentioned.add(name);
    for (const { name } of entry.message.toolsRemoved ?? []) mentioned.add(name) && on.delete(name);
    for (const { name } of entry.message.toolsAdded ?? []) mentioned.add(name) && on.add(name);
  }
  if (reload) for (const name of added) mentioned.add(name);
  if (reload || mentioned.size === 0) return mentioned;
  const end = process.argv.indexOf("--");
  const options = end < 0 ? process.argv : process.argv.slice(0, end);
  // With --no-builtin-tools, Pi restores nothing.
  if (options.some((option) => option === "--no-builtin-tools" || option === "-nbt")) return new Set();
  // A program that embeds Pi can ask for the same, and an extension is not told. When no built-in tool of the session is
  // on, a tool that was on is turned on again, unless --tools takes it away. When the program names one built-in tool, this
  // cannot be seen, and our tools stay off.
  const active = new Set(pi.getActiveTools());
  const builtIn = pi.getAllTools().filter(({ sourceInfo }) => sourceInfo.source === "builtin");
  if (builtIn.some(({ name }) => on.has(name) && active.has(name))) return mentioned;
  const listed = options.flatMap((value, i) =>
    ["--tools", "-t"].includes(options[i - 1] ?? "") ? value.split(",").map((name) => name.trim()) : [],
  );
  for (const name of on) if (!listed.includes(`-${name}`)) mentioned.delete(name);
  return mentioned;
}

/** Say which names other packages have already, and where those tools come from. */
function takenNotice(key: "webToolsLeftOut" | "webToolsOff", taken: ReturnType<ExtensionAPI["getAllTools"]>): string {
  const messages = JSON.parse(readFileSync(new URL("./messages.json", import.meta.url), "utf8"));
  // The address of a package can hold a password, so only a plain npm name is shown as it was typed.
  const from = taken.map(({ sourceInfo }) =>
    /^npm:(@[\w.-]+\/)?[\w.-]+(@[\w.^~-]+)?$/.test(sourceInfo.source) ? sourceInfo.source : sourceInfo.path,
  );
  const list = (values: string[]) => [...new Set(values)].join(", ");
  return messages[key]
    .replace("{tools}", () => list(taken.map(({ name }) => name)))
    .replace("{from}", () => list(from));
}
