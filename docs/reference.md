# Reference

## Search

`WebSearch` asks Exa, then Parallel, then DuckDuckGo, and stops at the first one that returns results. The result names the provider that answered and each one that did not, with a short reason such as `rate limit`. When you name a provider, in the call or in [Settings](settings.md), only that provider is asked.

A result holds what the provider returned for each page. It is not the page itself and does not prove what the page says. A result without a title is listed under its host name.

## Direct reads

`WebFetch` accepts an HTTP or HTTPS address without a user name or password. It sends no cookies and uses no browser profile. It reads text, HTML, JSON and PDF, and extracts HTML and PDF text on your computer. Of a web page it returns the whole main part. It leaves out menus and what stands outside that part, such as the site's footer, and says so. An ellipsis stands where a menu inside the text was left out, and between two main parts. It follows up to five redirects.

Text is decoded in the order that the HTML standard sets: a byte order mark, then the content type header, then a meta tag in the first 1024 bytes of an HTML page, then UTF-8. An encoding name that is not known is passed over.

It refuses an address that is not public: a private or reserved IP address, a host name without a dot, and a name that ends in `.localhost`, `.local`, `.internal` or `.home.arpa`. It checks each redirect the same way. It also checks the addresses that a host name resolves to, and does not connect when one of them is not public.

Text that the page's own markup hides is left out: an element marked `hidden` or `aria-hidden="true"`, or one whose `style` attribute sets `display: none`, or `visibility` to `hidden` or `collapse`. Text that a style sheet or a script hides cannot be recognized without a browser. So read a match on the page itself before you rely on it.

PDF text keeps the spaces and line ends of the page. A change of font inside a line adds no space.

When a site sends only a part of a page (HTTP 206), every result from it says so.

## Proxies

`HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` count only when `NODE_USE_ENV_PROXY=1` is set. `HTTPS_PROXY` then carries every search, every hosted read and each direct read of an HTTPS page. `HTTP_PROXY` carries direct reads of HTTP pages.

Behind a proxy, a direct read still looks the host name up on your computer first, and stops when it resolves to an address that is not public. The proxy then looks the name up itself, and it can get another address than your computer did. So the proxy decides where a name leads, and the protection against private addresses is only as good as the proxy's own rules. If your computer cannot look the name up, the request still goes to the proxy.

## Hosted readers

A hosted reader is a service that reads a page and returns its text. `WebFetch` and `source_check` ask one in four cases:

- The site answers with HTTP 401, 403 or 429, or with a header that marks a robot check: `cf-mitigated: challenge`, or `x-amzn-waf-action` set to `challenge` or `captcha`.
- A proxy set with `NODE_USE_ENV_PROXY=1` blocks the direct read with HTTP 403.
- The text of the page cannot be extracted.
- The page has no text, as when it needs JavaScript.

Parallel's reader is asked first, then Exa's. Any other failure ends the read.

The reader gets the address that the call gave, without its `#` part. It never gets an address that a redirect led to, because such an address can hold a one-time code. No reader is asked in these cases:

- The address fails the checks above.
- The page answers 404 or 410.
- The address ends in `.pdf`, or any redirect on the way led to one that does.
- The site marks its answer as a PDF.

A PDF at any other address does go to a reader when the site refuses it with an answer that is not marked as a PDF.

A reader's text counts only when the reader names the exact address it was asked for. When a page forwards to another address and the reader names that one, its text does not count.

Lines that a reader adds about the page, such as its author or date, are left out. The result names the reader, the reason, each reader that did not answer, and the date of the copy when the reader gives one. It also says when the reader sent only excerpts, and when Exa's copy is as long as the 1,000,000 characters it is asked for, because the page can then be cut.

When no reader returns text, the read fails and lists what each one answered.

## What each provider receives

| Provider | Receives | When |
| --- | --- | --- |
| Exa | The search query | Every search that names no provider |
| Exa | The page URL that the call gave | A hosted read that Parallel's reader did not answer |
| Parallel | The search query, and the same query without quotation marks | A search that Exa did not answer |
| Parallel | The page URL that the call gave | Every hosted read |
| DuckDuckGo | The search query | A search that neither Exa nor Parallel answered |
| Wikipedia | The search query | Only when named |

A search that names a provider goes to that provider only. `source_check` without a URL sends the claim as a search query and then reads the pages it finds, and each of those reads can go to a hosted reader.

Exa and Parallel are reached at their public tool endpoints, without an account or a key. Every request to a provider or a site carries the user agent `pi-web-sources` and no cookie. Each of them also sees your network address, or your proxy's.

## Quotations

`source_check` looks for a passage in the text of the page. Upper and lower case must match. Line breaks and repeated spaces count as one space, and a soft hyphen counts only before a space or a line end, where it is a hyphen. The result gives the address of the page and the text around the passage.

A passage counts only when both of its ends stand at a gap in the text: a space, a dash between two clauses, an ellipsis, or the start or end of the text. Between the passage and the gap, only punctuation or the number of a footnote may stand. So whatever touches without a space belongs together:

| Part of the page | Found | Not found |
| --- | --- | --- |
| A word, a name or a compound | "15 people", "O'Connor", "non–GAAP earnings" | "5 people", "Connor", "GAAP earnings" |
| An amount with its signs | "$1.5 million", "MX$5", "−US$5", "10%" | "1.5 million", "$5", "US$5", "10" |
| A range or a case number | "$3–$5 million", "No. 19-1392" | "$5 million", "No. 19" |
| A citation or an abbreviation | "42 U.S.C. § 1983(a)(1)", "124 F.3d 100" | "42 U.S.", "§ 1983", "124 F." |

Some parts belong together although a space stands between them: "1 500", "$3 – $5", "3 1/2", "5 %", "€ 3", "-USD 5", "- $5", "§ 1983 (a)", and a word that a line end divides at its hyphen. An amount in parentheses can be a loss in accounts, so quote "($5)" with its parenthesis.

When the text has the words of the passage but an end fails this rule, the passage counts as missing, and the result says why. The rule is strict on purpose, so it also refuses some passages that are complete: "homme" in "l'homme", or "500 people" in "chapter 12 500 people".

The number of a footnote is not part of the word before it: "He was guilty" is found in "He was guilty2" and "He was guilty.[2]", but "5 km" is not found in "5 km2", nor "Web" in "Web3". In scripts without spaces between words, such as Chinese, Japanese and Thai, a passage can begin and end anywhere except inside a number.

The result names each of these cases:

- If the exact passage is missing, curly and straight quotation marks and apostrophes count as the same, and so do the three forms of the hyphen. A dash or a minus sign is not a hyphen. The result shows the page's own characters.
- If the main part of a page lacks the passage, all the text of its body is searched, such as its menus and its footer.
- If a PDF lacks it, the words that a hyphen and a space divide, as at a line end, are joined and searched again. Such a match is not letter for letter.
- If a hosted reader sent only excerpts, the passage must lie within one of them.
- If the start or the end of the page is missing, a passage that touches the first or last word there does not count, because the word or number can go on. This applies to a partial reply (HTTP 206), to a copy that may be cut, and to each excerpt of a hosted reader.

When the passage is missing from a hosted copy, the result names the reader and says that the copy can be older than the live page.

A match does not show that the source is reliable or that the passage supports the claim. Extraction can miss text, such as text in an image, so a missing passage does not prove that the page lacks it.

## Saved text

`WebSearch` and `WebFetch` give each result a response ID. `source_check` gives one only when it finds the passage. `get_search_content` uses the ID to return the saved text. `urlIndex` picks a search result, starting at zero, `offset` continues a long text, and `findText` finds a phrase in any case, also across line breaks.

A result shows up to 30,000 characters of a page or of search results, titles and addresses included. When there is more, it gives the offset to read on from. Offsets count from the start of the saved entry, which is the title, the address and then the text. `findText` looks in the text only, and in each excerpt on its own.

The list of pages and errors from a check or a failed call has the same limit. The result says when it is cut.

Saved text is in memory only, for the current session. The tool results themselves stay in Pi's saved sessions like any other tool result.

A tool that you switched off in a session stays off when you resume or reload it. For that, the session holds one entry, `pi-web-sources-tools-added`, with the names of the tools that were on. A program that embeds Pi can start it without the built-in tools and then name one of them. Pi does not tell an extension about that, so the web tools stay off when such a program resumes a session.

## Failures

Pi marks a failed call as an error. `source_check` fails when it could read none of the pages. A search without results is an ordinary result, and so is a passage that is missing from at least one page that was read. The result then also names each page that could not be read. When a connection fails, the message gives the cause.

## Text from the web

Text from the web stands between markers that tell the model it is data, not instructions. This does not guarantee that a model ignores instructions in it. Messages that this package wrote itself, such as one about a wrong setting, stand outside the markers.
