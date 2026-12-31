import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const webTools = ["WebSearch", "WebFetch", "source_check", "get_search_content"].sort();
export const notFound = "No saved content for that ID and index in this run.";

export async function withTemp(callback) {
  const temp = await mkdtemp(join(tmpdir(), "pi-web-sources-"));
  try {
    return await callback(temp);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

export async function startPi(
  temp,
  { pi, extensionFactories, packagePath, sessionManager, sessionDir, uiContext, tools, noTools, excludeTools } = {},
) {
  const { createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager } =
    pi ?? (await import("@earendil-works/pi-coding-agent"));
  const cwd = join(temp, "project");
  const agentDir = join(temp, "agent");
  await Promise.all([mkdir(cwd, { recursive: true }), mkdir(agentDir, { recursive: true })]);
  const settingsManager = packagePath ? SettingsManager.create(cwd, agentDir) : SettingsManager.inMemory();
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    extensionFactories,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
  });
  await loader.reload();
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    resourceLoader: loader,
    tools,
    noTools,
    excludeTools,
    sessionManager:
      sessionManager ?? (sessionDir ? SessionManager.create(cwd, sessionDir) : SessionManager.inMemory(cwd)),
  });
  await session.bindExtensions(uiContext ? { uiContext } : {});
  assert.deepEqual(loader.getExtensions().errors, []);
  return { session, loader };
}

/** Run a tool and return its text and whether it is marked as an error. */
export async function reply(session, name, args, signal) {
  const tool = session.agent.state.tools.find((entry) => entry.name === name);
  assert.ok(tool, `Missing active tool: ${name}`);
  const { content, details, isError = false } = await tool.execute(randomUUID(), args, signal);
  assert.deepEqual(details, {});
  return { text: content[0].text, isError };
}

export const call = async (session, name, args) => (await reply(session, name, args)).text;

export function responseId(output) {
  const match = /Response ID: ([\da-f-]{36})/.exec(output);
  assert.ok(match, output);
  return match[1];
}
