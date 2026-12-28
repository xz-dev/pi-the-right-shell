import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { getModel } from "@earendil-works/pi-ai/compat";
import {
  createAgentSession, DefaultResourceLoader, SessionManager, SettingsManager,
  type ExtensionFactory, type CreateAgentSessionOptions,
} from "@earendil-works/pi-coding-agent";

export function workspace(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "pi-right-shell-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export function isolateHome(t: TestContext) {
  const previous = process.env.HOME;
  process.env.HOME = workspace(t);
  t.after(() => {
    if (previous === undefined) delete process.env.HOME;
    else process.env.HOME = previous;
  });
}

export async function host(t: TestContext, factory: ExtensionFactory | ExtensionFactory[], settings: Parameters<typeof SettingsManager.inMemory>[0] = {},
  options: CreateAgentSessionOptions = {}) {
  const cwd = options.cwd ?? workspace(t);
  const agentDir = join(cwd, "agent");
  const settingsManager = SettingsManager.inMemory(settings);
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager,
    extensionFactories: Array.isArray(factory) ? factory : [factory], noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    cwd, agentDir, settingsManager, resourceLoader, model: getModel("anthropic", "claude-haiku-4-5")!,
    sessionManager: SessionManager.inMemory(cwd), ...options,
  });
  t.after(() => session.dispose());
  const errors: string[] = [];
  await session.bindExtensions({ onError: (e) => errors.push(e.error) });
  await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "test" }, { cwd });
  assert.deepEqual(errors, []);
  function tool(name = "shell") {
    const found = session.agent.state.tools.find((item) => item.name === name);
    assert.ok(found, `missing ${name}`);
    return found;
  }
  return { session, cwd, tool };
}
