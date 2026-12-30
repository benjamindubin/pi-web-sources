# Settings

Every setting is an environment variable. Set it in the shell that starts Pi, for example `export PI_WEB_SOURCES_SEARCH_PROVIDER=duckduckgo`. None is required.

| Variable | Default | What it changes |
| --- | --- | --- |
| `PI_WEB_SOURCES_SEARCH_PROVIDER` | Unset | Unset, a search asks `exa`, then `parallel`, then `duckduckgo`. Set one of these names, or `wikipedia` for English Wikipedia, to ask only that provider. The `provider` input of a tool does the same for one call. |
| `PI_WEB_SOURCES_SEARCH_PROXY` | Unset | Sends searches through this HTTP or HTTPS proxy, whatever the proxy variables below say. |
| `PI_WEB_SOURCES_PDF_MAX_PAGES` | `500` | The number of pages to read from a PDF. The `maxPdfPages` input of `WebFetch` overrides it for one call. |
| `PI_WEB_SOURCES_MAX_RESPONSE_MIB` | `20` | The largest response to accept, in MiB after decompression. |
| `PI_WEB_SOURCES_TIMEOUT_MS` | `30000` | How long one search or page download may take, name lookups, connecting and redirects included, in milliseconds, up to `2147483647`. When several providers are tried, each gets this time. |
| `NODE_USE_ENV_PROXY` | Unset | Set it to `1` to use the three proxy variables below. Otherwise they are ignored. |
| `HTTPS_PROXY`, `https_proxy` | Unset | The proxy for searches, hosted reads and HTTPS pages. |
| `HTTP_PROXY`, `http_proxy` | Unset | The proxy for HTTP pages. |
| `NO_PROXY`, `no_proxy` | Unset | The hosts to reach without `HTTPS_PROXY` or `HTTP_PROXY`, separated by commas. `example.org`, `.example.org` and `*.example.org` each cover the domain and its subdomains. Add `:443` to cover one port, or use `*` for every host. |

The numbers must be whole and at least 1. A proxy address cannot hold a user name or password.

With a proxy, the proxy looks host names up itself and decides where each one leads. Your computer's own check can see a public address while the proxy gets a private one. The protection against private addresses is then only as good as the proxy's own rules. [Proxies](reference.md#proxies) says what is still checked on your computer.
