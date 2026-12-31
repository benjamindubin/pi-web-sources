import assert from "node:assert/strict";
import { test } from "node:test";
import webSources from "../../index.ts";
import { startPi, webTools, withTemp } from "../helpers/pi.mjs";

/** Another package with tools of these names. Each says that it answered. */
const add = (pi, names) => {
  for (const name of names) {
    pi.registerTool({
      name,
      label: name,
      description: `Someone else's ${name}.`,
      parameters: { type: "object", properties: {} },
      execute: async () => ({ content: [{ type: "text", text: `the other ${name}` }], details: {} }),
    });
  }
};
const loading = (names) => (pi) => add(pi, names);
const starting = (names) => (pi) => pi.on("session_start", () => add(pi, names));

/** Start Pi with these extensions, and collect what a person is told. */
async function start(temp, extensionFactories) {
  const told = [];
  const { session } = await startPi(temp, {
    extensionFactories,
    uiContext: { notify: (message, type) => told.push({ message, type }) },
  });
  const active = session.agent.state.tools;
  const ours = active.filter((tool) => webTools.includes(tool.name) && !tool.description.startsWith("Someone else's"));
  return { session, told, active: active.map((tool) => tool.name), ours: ours.map((tool) => tool.name).sort() };
}

const shared = ["source_check", "get_search_content"];
for (const [when, extensions, names] of [
  ["loaded before ours", [loading(shared), webSources], shared],
  ["loaded after ours", [webSources, loading(shared)], shared],
  ["with all four names", [webSources, loading(webTools)], webTools],
  ["added at the start of the session", [starting(shared), webSources], shared],
])
  test(`beside another package's tools, ${when}, Pi starts and only that package's tools are there`, async () =>
    withTemp(async (temp) => {
      const { session, told, active, ours } = await start(temp, extensions);
      try {
        assert.deepEqual(ours, []);
        for (const name of names) {
          assert.equal(active.filter((one) => one === name).length, 1);
          const { content } = await session.agent.state.tools.find((tool) => tool.name === name).execute("1", {});
          assert.equal(content[0].text, `the other ${name}`);
        }
        assert.equal(told.length, 1);
        assert.equal(told[0].type, "warning");
        for (const name of names) assert.ok(told[0].message.includes(name), told[0].message);
        assert.match(told[0].message, /^pi-web-sources is off\b/);
      } finally {
        session.dispose();
      }
    }));

for (const [names, left] of [
  [["source_check"], ["WebFetch", "WebSearch", "get_search_content"]],
  [
    ["WebFetch", "WebSearch"],
    ["get_search_content", "source_check"],
  ],
])
  test(`beside another package's ${names.join(" and ")}, the other tools of this package work`, async () =>
    withTemp(async (temp) => {
      for (const extensions of [
        [loading(names), webSources],
        [webSources, loading(names)],
        [starting(names), webSources],
      ]) {
        const { session, told, active, ours } = await start(temp, extensions);
        assert.deepEqual(ours, left);
        for (const name of names) assert.equal(active.filter((one) => one === name).length, 1);
        assert.equal(told.length, 1);
        assert.match(told[0].message, /^pi-web-sources works without /);
        for (const name of names) assert.ok(told[0].message.includes(name), told[0].message);
        session.dispose();
      }
    }));

test("get_search_content alone is not added, because no other tool would save anything for it", async () =>
  withTemp(async (temp) => {
    const { session, told, ours } = await start(temp, [loading(["WebSearch", "WebFetch", "source_check"]), webSources]);
    assert.deepEqual(ours, []);
    assert.match(told[0].message, /^pi-web-sources is off\b/);
    session.dispose();
  }));

test("the notice names an npm package as Pi lists it, and never shows a password from a package's address", () => {
  const path = "/somewhere/tools/index.ts";
  for (const [source, shown] of [
    ["npm:pi-web-access", "npm:pi-web-access"],
    ["npm:@team/tools@1.2.3", "npm:@team/tools@1.2.3"],
    ["git:https://user:example-password@example.org/team/tools.git", path],
    ["https://user:example-password@example.org/team/tools.git", path],
    ["npm:tools@git+https://user:example-password@example.org/team/tools.git", path],
  ]) {
    let startSession;
    const told = [];
    webSources({
      on: (_name, handler) => (startSession = handler),
      registerTool: () => {},
      getAllTools: () => [{ name: "get_search_content", sourceInfo: { source, path } }],
    });
    startSession({}, { ui: { notify: (message) => told.push(message) } });
    assert.equal(told.length, 1);
    assert.ok(told[0].includes(`come from ${shown}.`), told[0]);
    assert.ok(!told[0].includes("example-password"), told[0]);
  }
});

test("alone, or beside other names, the four tools are there and nothing is said", async () =>
  withTemp(async (temp) => {
    for (const extensions of [[webSources], [loading(["web_search"]), webSources]]) {
      const { session, told, ours } = await start(temp, extensions);
      assert.deepEqual(ours, webTools);
      assert.deepEqual(told, []);
      session.dispose();
    }
  }));

test("two copies of this package give the four tools once", async () =>
  withTemp(async (temp) => {
    const { session, told, active } = await start(temp, [webSources, (pi) => webSources(pi)]);
    assert.deepEqual(active.filter((name) => webTools.includes(name)).sort(), webTools);
    assert.equal(told.length, 1);
    session.dispose();
  }));
