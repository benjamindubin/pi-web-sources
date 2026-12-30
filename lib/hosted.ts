import type { SearchHit } from "./search.ts";
import { clip } from "./text.ts";
import { publicUrl, type Request, readBody, readSearch, withNetworkTimeout } from "./transport.ts";
import { own } from "./untrusted-fence.ts";

export type HostedProvider = "exa" | "parallel";
/** `excerpts` is set when the reader sent parts of the page only. `cut` is set when the text can go on. */
export type HostedPage = { title: string; text: string; acquired?: string; excerpts?: true; cut?: true };

/** A provider failure with a short label this package wrote, safe to show outside the fence. */
export class ProviderError extends Error {
  readonly brief: string;
  constructor(message: string, brief: string) {
    super(message);
    this.brief = brief;
  }
}

// Each vendor's endpoint and tool names live here, as would its credentials. Neither needs a key.
const vendors: Record<HostedProvider, { endpoint: string; search: string; read: string }> = {
  exa: { endpoint: "https://mcp.exa.ai/mcp", search: "web_search_exa", read: "web_fetch_exa" },
  parallel: { endpoint: "https://mcp.parallel.ai/mcp", search: "web_search", read: "web_fetch" },
};
const rateLimit = /rate.?limit|too many requests|quota/i;
type Reply = {
  result?: { content?: { type?: string; text?: string }[]; isError?: boolean };
  error?: { message?: string };
};

function parseReply(body: string): Reply {
  const candidates = body
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5));
  for (const candidate of candidates.length ? candidates : [body]) {
    try {
      const reply = JSON.parse(candidate) as Reply;
      if (reply && (reply.result || reply.error)) return reply;
    } catch {
      /* Try the next event. */
    }
  }
  throw new ProviderError(`Unreadable reply: ${clip(body, 300)}`, "unreadable reply");
}

async function callTool(
  provider: HostedProvider,
  tool: string,
  args: Record<string, unknown>,
  proxy: string | undefined,
  signal: AbortSignal | undefined,
  request?: Request,
): Promise<string> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } });
  return withNetworkTimeout(signal, (networkSignal) =>
    readSearch(
      new URL(vendors[provider].endpoint),
      proxy,
      networkSignal,
      async (response) => {
        const text = new TextDecoder().decode(await readBody(response));
        if (response.status === 429)
          throw new ProviderError(`${provider} rate limit: ${clip(text, 300)}`, "rate limit");
        if (!response.ok)
          throw new ProviderError(
            `${provider} returned HTTP ${response.status}: ${clip(text, 300)}`,
            `HTTP ${response.status}`,
          );
        const reply = parseReply(text);
        const content = (reply.result?.content ?? []).map((part) => part.text ?? "").join("\n");
        const failure = reply.error
          ? (reply.error.message ?? "an error without a message")
          : reply.result?.isError
            ? content
            : undefined;
        if (failure !== undefined) {
          throw new ProviderError(
            `${provider}: ${clip(failure, 300)}`,
            rateLimit.test(failure) ? "rate limit" : "error",
          );
        }
        return content;
      },
      request,
      {
        body,
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      },
    ),
  );
}

/** One search result from a provider's values, or none when it has no public address. */
export function hit(url: unknown, title: unknown, text: unknown): SearchHit[] {
  if (typeof url !== "string") return [];
  try {
    return [
      {
        url: publicUrl(url).href,
        title: typeof title === "string" && title.trim() ? title.trim() : new URL(url).hostname,
        text: typeof text === "string" ? text.trim() : "",
      },
    ];
  } catch {
    return [];
  }
}

// A reader's text counts only when the reader names the exact page that was asked for:
// the same scheme, host, port, path and query.
function samePage(returned: unknown, asked: string): boolean {
  if (typeof returned !== "string") return false;
  try {
    return publicUrl(returned).href === asked;
  } catch {
    return false;
  }
}
const otherPage = (provider: HostedProvider) =>
  own(new ProviderError(`${provider} answered for a different page.`, "different page"));

/** A reader's excerpts, without any that are blank or not text. */
const readExcerpts = (excerpts: unknown): string[] =>
  Array.isArray(excerpts)
    ? excerpts.filter((part): part is string => typeof part === "string" && part.trim() !== "")
    : [];
/** What stands between two excerpts. The page can hold anything there. */
export const excerptGap = "\n...\n";
const joinExcerpts = (excerpts: string[]) => excerpts.join(excerptGap);
/** The most characters of a page that one reader is asked for. The other has no such setting. */
const exaMaxCharacters = 1_000_000;

function parseJson(provider: HostedProvider, content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
  } catch {
    /* Reported below. */
  }
  throw new ProviderError(`${provider} sent an unreadable result: ${clip(content, 300)}`, "unreadable reply");
}

/** Leave out the rule that separates one result from the next. */
function withoutRule(text: string): string {
  const trimmed = text.trimEnd();
  return trimmed.endsWith("\n---") ? trimmed.slice(0, -4) : trimmed;
}

export async function searchHosted(
  provider: HostedProvider,
  query: string,
  proxy: string | undefined,
  signal?: AbortSignal,
  request?: Request,
): Promise<SearchHit[]> {
  if (provider === "exa") {
    const content = await callTool(
      provider,
      vendors.exa.search,
      { query, objective: query, numResults: 5 },
      proxy,
      signal,
      request,
    );
    return content.split(/\n\n(?=Title: [^\n]*\nURL: )/).flatMap((block) => {
      const match = /^Title: ([^\n]*)\nURL: (\S+)/.exec(block.trimStart());
      if (!match) return [];
      const at = block.indexOf("\nHighlights:\n");
      return hit(match[2], match[1] === "N/A" ? "" : match[1], at < 0 ? "" : withoutRule(block.slice(at + 13)));
    });
  }
  // This vendor rejects quoted phrases in keyword queries.
  const content = await callTool(
    provider,
    vendors.parallel.search,
    { objective: query, search_queries: [query.replaceAll('"', "")] },
    proxy,
    signal,
    request,
  );
  const results = parseJson(provider, content).results;
  return (Array.isArray(results) ? results : []).flatMap((entry: Record<string, unknown>) =>
    hit(entry?.url, entry?.title, joinExcerpts(readExcerpts(entry?.excerpts))),
  );
}

export async function readHosted(
  provider: HostedProvider,
  url: string,
  signal?: AbortSignal,
  request?: Request,
): Promise<HostedPage> {
  const target = publicUrl(url).href;
  if (provider === "exa") {
    const content = await callTool(
      provider,
      vendors.exa.read,
      { urls: [target], maxCharacters: exaMaxCharacters },
      undefined,
      signal,
      request,
    );
    // The reply is a title line, the URL, optional lines about the date and author, a blank line,
    // then the page. Only what follows the blank line is page text.
    const reply = /^# ([^\n]*)\nURL: (\S+)(?:\n(?:Published|Author): [^\n]*)*(?:\n\n([\s\S]*))?$/.exec(content);
    if (!reply) throw new ProviderError(`exa sent an unreadable page: ${clip(content, 300)}`, "unreadable reply");
    if (!samePage(reply[2], target)) throw otherPage(provider);
    const body = reply[3] ?? "";
    const text = body.trim();
    if (!text) throw own(new ProviderError("exa returned no page text.", "no page text"));
    return { title: reply[1].trim(), text, ...(body.length >= exaMaxCharacters ? { cut: true } : {}) };
  }
  const parsed = parseJson(
    provider,
    await callTool(provider, vendors.parallel.read, { urls: [target], full_content: true }, undefined, signal, request),
  );
  const page = (Array.isArray(parsed.results) ? parsed.results[0] : undefined) as Record<string, unknown> | undefined;
  if (!page) {
    const error = (Array.isArray(parsed.errors) ? parsed.errors[0] : undefined) as Record<string, unknown> | undefined;
    if (typeof error?.error_type !== "string")
      throw own(new ProviderError("parallel could not read the page.", "error"));
    throw new ProviderError(`parallel could not read the page: ${error.error_type}`, "error");
  }
  if (!samePage(page.url, target)) throw otherPage(provider);
  const excerpts = typeof page.full_content === "string" ? undefined : readExcerpts(page.excerpts);
  const text = (excerpts ? joinExcerpts(excerpts) : String(page.full_content)).trim();
  if (!text) throw own(new ProviderError("parallel returned no page text.", "no page text"));
  return {
    title: typeof page.title === "string" ? page.title.trim() : "",
    text,
    acquired: typeof page.acquired_at === "string" ? page.acquired_at : undefined,
    ...(excerpts ? { excerpts: true } : {}),
  };
}
