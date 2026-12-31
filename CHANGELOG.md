# Changelog

## [1.0.2] - 2026-12-31

- A tool that you switch off in a session stays off when you resume or reload that session. Version 1.0.1 turned it on again.

## [1.0.1] - 2026-12-30

- Pi starts when another package, such as [pi-web-access](https://github.com/nicobailon/pi-web-access), already has a tool of the same name. Before, Pi stopped at its start with a message such as `Tool "source_check" conflicts`. pi-web-sources now leaves out the tools that are there already. It stays off when `get_search_content` is one of them, because its other tools need its own. A notice says which package to remove.

## [1.0.0] - 2026-12-30

- This is the first public release. The [README](README.md) says what it does and how to install it.
