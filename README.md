# pi-web-sources

Pi reads the files on your computer. It has no tool of its own for the web. With `pi-web-sources`, Pi can search the web, read public pages and PDFs, and check whether a page contains a quotation word for word.

![Pi answers what the James Webb Space Telescope found in two months: three discoveries, each with a link to NASA and a quotation that source_check found on the page. The middle of the session is cut out](docs/web-research.png)

You need no account and no API key. Your searches go to public search providers, so keep private information out of them. [What leaves your computer](#what-leaves-your-computer) says who receives what.

## What it needs

- macOS or Linux.
- [Pi](https://pi.dev) 1.5.2 or later.
- Node 22.19 or later.
- Network access to the search providers and to the pages you want to read.

## Install

```sh
pi install npm:pi-web-sources
```

Start Pi, or run `/reload` in an open session. An npm install needs no setup script.

### If another package has the same tools

When another package already has a tool named `WebSearch`, `WebFetch` or `source_check`, pi-web-sources leaves that one out, and its other tools work. When another package has `get_search_content`, pi-web-sources stays off, because its other tools need its own. A notice at the start of Pi names the tools and the package they come from.

[pi-web-access](https://github.com/nicobailon/pi-web-access) has `get_search_content`. To change over from it, remove it first:

```sh
pi remove npm:pi-web-access
pi install npm:pi-web-sources
```

### Install from a clone instead

```sh
git clone https://github.com/benjamindubin/pi-web-sources.git
cd pi-web-sources
script/setup
```

`script/setup` installs the libraries at the versions in `package-lock.json` and registers the clone with Pi. Keep the folder, because Pi loads the extension from it.

`script/setup --check` changes nothing. It passes when Pi lists the clone and each library has its locked version. Otherwise it names the first problem and exits with status 1.

## Use

Ask Pi in plain words:

> What did the James Webb Space Telescope find in the last two months? Give me the three most striking results from NASA or ESA pages, each with a quotation that you checked.

Pi searches the web, reads the pages that matter, and checks each quotation on its page. The picture above shows the end of such a session.

A check that finds the quotation starts with `passage-found` and shows the text around it. A check that does not find it starts with `missing-evidence`. If the page cannot be read, the check fails and says why.

Pi chooses among four tools. They are not slash commands.

| Tool | What it does |
| --- | --- |
| `WebSearch` | Finds public pages and shows an address, a title and a short text for each |
| `WebFetch` | Reads a public web page or PDF and keeps its text for this session |
| `source_check` | Looks for an exact passage on a page, not in a search result |
| `get_search_content` | Finds or continues text that was already read, without a network request |

If you leave out the address, `source_check` first sends the claim to the search providers to find pages. Keep private information out of the claim.

Quote whole words, names, amounts and citations. "No. 19" is not found on a page that says "No. 19-1392", and the result says why.

A passage that is found shows where the words are. It does not show that they are true, so read it in context. A passage that is missing leaves the claim unverified.

[Settings](docs/settings.md) lists what you can change, such as the search provider, a proxy and the size limits. [Reference](docs/reference.md) explains how each tool behaves.

### What leaves your computer

- **A search**, or a claim that you check without an address, goes to Exa. If Exa fails or finds nothing, it goes to Parallel, and then to DuckDuckGo. Wikipedia is asked only when you or Pi name it.
- **A page** is read directly from its site. If the site refuses, a proxy blocks the request, or the page has no readable text, the address that you or Pi gave goes to Parallel's page reader, and to Exa's if Parallel's does not answer. An address that the site forwards to is never sent. The result names the reader that answered.
- **No page reader** gets a private address, a page that is missing, an address that ends in `.pdf` or forwards to one, or an address where the site answers with a file marked as a PDF. If a site refuses a PDF at any other address with a web page, that address can go to a page reader.

If you name a provider, the search goes only to that one. Each site and provider also sees your network address. [What each provider receives](docs/reference.md#what-each-provider-receives) has the full table.

## Limits

- It does not sign in, run a browser, or read text in images, such as a scanned PDF.
- Exa and Parallel are used without an account, so their limits for anonymous use apply. DuckDuckGo can refuse automatic searches, and the result then says that it failed.
- Without a browser it cannot tell which text a style sheet or a script hides, so read a passage that is found on the page itself.
- A page reader's copy can be older than the live page, and it can hold only excerpts. The result says so.
- With a proxy, the proxy decides where a host name leads. The protection against private addresses is then only as good as the proxy's own rules.
- Saved text is gone when the session ends or reloads, or when you switch to another one. Reopening an old session does not bring it back.
- Text from the web is marked as data for the model. That lowers the risk that a page's hidden instructions are followed. It does not remove it.

## Run the tests

In a clone, run `npm ci` and then `script/test`. It runs the tests and the static checks, and names each checker that is not installed. One test packs the extension and installs its libraries from the npm registry.

`script/bench` tries the tools on the live web from a temporary Pi folder. It sends real searches and page requests.

## Uninstall

If you installed from npm, run `pi remove npm:pi-web-sources`.

If you installed from a clone, run `script/setup --uninstall` in it. You can then delete the folder.

Results that Pi already showed stay in your saved sessions.

## Works well with

These packages work beside pi-web-sources. Each is optional: pi-web-sources needs none of them, and none of them needs pi-web-sources.

- [pi-midnight](https://github.com/benjamindubin/pi-midnight) gives Pi dark and light themes with a model line and a status line. Each search, page read and quotation check then takes one short card, which you can open for the details.

---

This package began as a version of [pi-web-access](https://github.com/nicobailon/pi-web-access) by Nico Bailon.
