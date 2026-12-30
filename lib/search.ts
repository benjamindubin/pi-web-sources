import { parseHTML } from "linkedom";
import { hit, ProviderError, searchHosted } from "./hosted.ts";
import { clip } from "./text.ts";
import { type Request, readBody, readSearch, withNetworkTimeout } from "./transport.ts";
import { own } from "./untrusted-fence.ts";

export type SearchHit = { url: string; title: string; text: string };
export const searchProviders = ["exa", "parallel", "duckduckgo", "wikipedia"] as const;
export type SearchProvider = (typeof searchProviders)[number];
/** The providers a search tries, in order, when none is named. */
export const searchOrder: readonly SearchProvider[] = ["exa", "parallel", "duckduckgo"];
const ddg = "https://html.duckduckgo.com/html/";
const wiki = "https://en.wikipedia.org/w/rest.php/v1/search/page";

export async function searchWeb(
  query: string,
  provider: SearchProvider,
  proxy: string | undefined,
  signal?: AbortSignal,
  request?: Request,
): Promise<SearchHit[]> {
  if (provider === "exa" || provider === "parallel") return searchHosted(provider, query, proxy, signal, request);
  const url = new URL(provider === "wikipedia" ? wiki : ddg);
  url.searchParams.set("q", query);
  if (provider === "wikipedia") url.searchParams.set("limit", "5");
  return withNetworkTimeout(signal, (networkSignal) =>
    readSearch(
      url,
      proxy,
      networkSignal,
      async (response) => {
        const text = new TextDecoder().decode(await readBody(response));
        if (!response.ok || response.status === 202) {
          // DuckDuckGo answers 202 with a challenge page when it limits a client.
          const limited = response.status === 202 || response.status === 429;
          throw new ProviderError(
            `Search returned HTTP ${response.status}: ${clip(text, 300)}`,
            limited ? "rate limit" : `HTTP ${response.status}`,
          );
        }
        if (provider === "wikipedia") {
          const body = JSON.parse(text) as { pages: { key: string; title: string; excerpt: string }[] };
          return body.pages.flatMap((page) =>
            hit(
              `https://en.wikipedia.org/wiki/${encodeURIComponent(page.key)}`,
              page.title,
              parseHTML(`<body>${page.excerpt ?? ""}</body>`).document.querySelector("body")?.textContent,
            ),
          );
        }
        const { document } = parseHTML(text);
        const hits: SearchHit[] = [];
        for (const result of document.querySelectorAll(".result")) {
          if (result.classList.contains("result--ad")) continue;
          const anchor = result.querySelector(".result__a");
          const href = anchor?.getAttribute("href");
          if (!href) continue;
          let target: URL;
          try {
            target = new URL(href, ddg);
          } catch {
            continue;
          }
          hits.push(
            ...hit(
              target.hostname === "duckduckgo.com" || target.hostname.endsWith(".duckduckgo.com")
                ? (target.searchParams.get("uddg") ?? target.href)
                : target.href,
              anchor?.textContent,
              result.querySelector(".result__snippet")?.textContent,
            ),
          );
          if (hits.length === 5) break;
        }
        if (!hits.length && !document.querySelector(".no-results")) {
          throw own(
            new Error(
              "DuckDuckGo did not return a search results page. Try the Wikipedia provider for encyclopedia sources.",
            ),
          );
        }
        return hits;
      },
      request,
    ),
  );
}
