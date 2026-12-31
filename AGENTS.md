# pi-web-sources

## Writing

- README, CHANGELOG and docs are for people: use the `technical-writing` and `unslop` skills when installed.
- AGENTS.md, prompts and skills are for agents: use `writing-for-agents` when installed, and `skill-writing` too for a skill.
- One idea per paragraph, at most 100 words; detail goes on the reference page.
- Match the siblings of anything you add; name nothing that will go out of date.
- When behavior changes, rewrite the sentences that describe it, and check each against the code.

## Changes

- Keep the installed entry point in `index.ts`. Register only the four tools in the README, and only when a session starts: Pi does not start when two packages add a tool of the same name while it loads. Register a tool that the session already knows with `defaultActive: false`, so that Pi restores whether it was on or off.
- Check public addresses at connection time and on redirects. Behind a proxy, the proxy decides where a name leads, so the local check protects only as well as the proxy's own rules. Keep that check, and say so where a document describes it.
- Keep remote text inside the untrusted-content fence. Wrap an error in `own()` only when this package wrote its whole message, because that message then stands outside the fence.
- Keep each hosted vendor's endpoint, tool names and credentials in `lib/hosted.ts`. Send a vendor only the public URL that the caller gave, never one that a redirect led to, which can hold a one-time code. Send it only when the site refused the direct read, an opted-in proxy (`NODE_USE_ENV_PROXY=1`) blocked it with HTTP 403, or it gave no readable text.
- `lib/page.ts` replaces one undocumented method of the article finder, so its version is pinned exactly. Before you change that version, run the heading test in `test/unit/page.test.mjs`.
- The `overrides` in `package.json` keep versions with published vulnerabilities out of this clone and never reach npm users, whose versions the packed-install test runs. Remove each one when linkedom or Pi asks for a fixed version itself.
- When a provider or route changes, update the table in `docs/reference.md` that says what each provider receives.
- Save content in the current runtime only. Pi's ordinary conversation history is not the result store.
- Before committing, check the edited passage for wording changes or run the regression test for changed behavior. Install dependencies with `npm ci` when needed. The full suite, `script/test`, runs `script/check` alongside the test files in the standard Node pool. Use `script/bench` when the change needs live search, fetch, or citation verification.
- Verify the standard required checks on the final commit before merging. Do not repeat a full local suite or separate review solely because the commit ID changed.

## Layout

| Entry or check | Reason |
|---|---|
| `index.ts` | It is the installed entry point. |
