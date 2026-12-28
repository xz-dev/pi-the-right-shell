import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { HISTORY_TYPE } from "../src/history.ts";
const HISTORY_VERSION = 1; // Existing sessions from before the host ownership fix.

const model = {
  id: "scripted",
  name: "scripted",
  provider: "scripted",
  api: "openai-responses",
  baseUrl: "http://127.0.0.1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 8000,
  maxTokens: 1000,
};

test("both ownership settings install repair and resume existing history", async () => {
  const previous = process.env.PI_NO_PROCESS_OWNERSHIP;
  process.env.PI_NO_PROCESS_OWNERSHIP = "1";
  const cwd = await mkdtemp(join(tmpdir(), "right-shell-session-"));
  const agentDir = await mkdtemp(join(tmpdir(), "right-shell-agent-"));
  try {
    const settingsManager = SettingsManager.create(cwd, agentDir);
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      additionalExtensionPaths: [join(process.cwd(), "index.ts")],
    });
    await resourceLoader.reload();
    const sessionManager = SessionManager.inMemory(cwd);
    sessionManager.appendCustomEntry(HISTORY_TYPE, {
      version: HISTORY_VERSION,
      toolCallId: "resumed-call",
      shell: "bash",
      originalCommand: "gti status",
      correctionCount: 1,
      disposition: "repaired",
      steps: [{ kind: "execution", command: "git status", exitCode: 0 }],
    });
    const { session, extensionsResult } = await createAgentSession({
      cwd,
      agentDir,
      settingsManager,
      resourceLoader,
      sessionManager,
      model: model as never,
    });
    await session.bindExtensions({});
    await session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "test" }, { cwd });
    assert.deepEqual(extensionsResult.errors, []);
    const names = session.agent.state.tools.map((tool) => tool.name);
    assert.ok(names.includes("shell"));
    assert.ok(names.includes("shell_history"));
    const bash = session.agent.state.tools.find((tool) => tool.name === "shell");
    assert.match(JSON.stringify(bash?.parameters), /skipCheck/);
    const history = session.agent.state.tools.find((tool) => tool.name === "shell_history");
    const page = await history?.execute("lookup", { toolCallId: "resumed-call" });
    const body = page?.content.map((part) => (part.type === "text" ? part.text : "")).join("") ?? "";
    assert.match(body, /resumed-call/);
    assert.match(body, /git status/);
    const before = sessionManager.getBranch().filter((entry) => entry.type === "custom").length;
    await history?.execute("lookup", {});
    assert.equal(sessionManager.getBranch().filter((entry) => entry.type === "custom").length, before);

    const ownedDir = await mkdtemp(join(tmpdir(), "right-shell-owned-"));
    const ownedAgent = await mkdtemp(join(tmpdir(), "right-shell-owned-agent-"));
    process.env.PI_NO_PROCESS_OWNERSHIP = "0";
    try {
      const ownedSettings = SettingsManager.create(ownedDir, ownedAgent);
      const ownedLoader = new DefaultResourceLoader({
        cwd: ownedDir,
        agentDir: ownedAgent,
        settingsManager: ownedSettings,
        additionalExtensionPaths: [join(process.cwd(), "index.ts")],
      });
      await ownedLoader.reload();
      const owned = await createAgentSession({
        cwd: ownedDir,
        agentDir: ownedAgent,
        settingsManager: ownedSettings,
        resourceLoader: ownedLoader,
        sessionManager: SessionManager.inMemory(ownedDir),
        model: model as never,
      });
      await owned.session.bindExtensions({});
      await owned.session.extensionRunner.emitBeforeAgentStart({ messageType: "user", prompt: "test" }, { cwd: ownedDir });
      const ownedBash = owned.session.agent.state.tools.find((tool) => tool.name === "shell");
      assert.match(JSON.stringify(ownedBash?.parameters), /skipCheck/);
      assert.ok(owned.session.agent.state.tools.some((tool) => tool.name === "shell_history"));
    } finally {
      await rm(ownedDir, { recursive: true, force: true });
      await rm(ownedAgent, { recursive: true, force: true });
    }
  } finally {
    if (previous === undefined) delete process.env.PI_NO_PROCESS_OWNERSHIP;
    else process.env.PI_NO_PROCESS_OWNERSHIP = previous;
    await rm(cwd, { recursive: true, force: true });
    await rm(agentDir, { recursive: true, force: true });
  }
});

test("documented unload leaves stored history unread by the native tool", async () => {
  const session = SessionManager.inMemory("/tmp");
  session.appendCustomEntry(HISTORY_TYPE, {
    version: HISTORY_VERSION,
    toolCallId: "kept",
    shell: "bash",
    originalCommand: "echo hi",
    correctionCount: 0,
    disposition: "accepted",
    steps: [],
  });
  const native = (await import("@earendil-works/pi-coding-agent")).createBashToolDefinition("/tmp", {
    shellPath: "/bin/bash",
  });
  const result = await native.execute(
    "native",
    { command: "printf native" },
    undefined,
    undefined,
    { cwd: "/tmp", sessionManager: session } as never,
  );
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  assert.match(text, /native/);
  assert.equal(text.includes("kept"), false);
});
