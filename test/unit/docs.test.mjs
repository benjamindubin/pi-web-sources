import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { searchProviders } from "../../lib/search.ts";

const read = (name) => readFile(new URL(`../../docs/${name}`, import.meta.url), "utf8");

test("the documents name every search provider the code can ask, and no other", async () => {
  const reference = await read("reference.md");
  const section = reference.slice(reference.indexOf("## What each provider receives"));
  const table = section.slice(0, section.indexOf("\n## ", 3));
  const rows = table
    .split("\n")
    .filter((line) => line.startsWith("| ") && !line.startsWith("| Provider") && !line.startsWith("| ---"));
  assert.ok(
    rows.every((row) =>
      row
        .split("|")
        .slice(1, 4)
        .every((cell) => cell.trim()),
    ),
    "Every cell needs text",
  );
  assert.deepEqual(
    [...new Set(rows.map((row) => row.split("|")[1].trim().toLowerCase()))].sort(),
    [...searchProviders].sort(),
  );
  const settings = await read("settings.md");
  const row = settings.split("\n").find((line) => line.startsWith("| `PI_WEB_SOURCES_SEARCH_PROVIDER`"));
  for (const provider of searchProviders) assert.ok(row.includes(`\`${provider}\``), provider);
});
