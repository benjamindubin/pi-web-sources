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
