# Changelog

## [Unreleased]

- When a page or a list of search results is too long to show, `WebFetch` and `WebSearch` now also say that `get_search_content` finds words in the rest with `findText`. Before, they named only the offset to read on from, and a model could read a very long page part by part.
- `source_check` says when a quotation with an ellipsis stands only outside the main part of a page, such as in a footer. The saved text then holds the passage. Before, the note was missing, and `get_search_content` could not find the passage.
- `source_check` finds a sentence after a heading that ends with a period, on law sites that write the two without a space. A name in two headings, such as "Black" and "Rock Inc.", stays one word.

## [1.0.2] - 2026-12-31

- A tool that you switch off in a session stays off when you resume or reload that session. Version 1.0.1 turned it on again.

## [1.0.1] - 2026-12-30

- Pi starts when another package, such as [pi-web-access](https://github.com/nicobailon/pi-web-access), already has a tool of the same name. Before, Pi stopped at its start with a message such as `Tool "source_check" conflicts`. pi-web-sources now leaves out the tools that are there already. It stays off when `get_search_content` is one of them, because its other tools need its own. A notice says which package to remove.

## [1.0.0] - 2026-12-30

- This is the first public release. The [README](README.md) says what it does and how to install it.
