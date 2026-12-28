import assert from "node:assert/strict";
import test from "node:test";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import { registerShells, supported } from "../src/native.ts";
import { shellToolIds } from "../src/ownership.ts";
import { host } from "./host.ts";
import { accept, repair, scripted } from "./scripted.ts";
import { existsSync } from "node:fs";
import { join } from "node:path";

const delegate = (pi: Parameters<typeof registerShells>[0]) => registerShells(pi, (call) => call.run());

test("active native shell keeps settings, working directory, renderers and live updates", async (t) => {
  const { session, cwd, tool } = await host(t, delegate, { shellPath: "/bin/bash", shellCommandPrefix: "export PRE=before" });
  const native = createBashToolDefinition(cwd);
  const def = session.getToolDefinition("shell")!;
  assert.ok(session.getActiveToolNames().includes("bash"));
  const bash = session.getToolDefinition("bash")!;
  assert.deepEqual(bash.parameters, native.parameters);
  assert.equal(bash.promptSnippet, native.promptSnippet);
  assert.deepEqual(bash.promptGuidelines, native.promptGuidelines);
  assert.equal(bash.renderCall?.toString(), native.renderCall!.toString());
  assert.equal(bash.renderResult?.toString(), native.renderResult!.toString());
  assert.match(JSON.stringify(def.parameters), /skipCheck/);
  assert.equal(def.renderCall?.toString(), native.renderCall!.toString());
  assert.equal(def.renderResult?.toString(), native.renderResult!.toString());
  const updates: string[] = [];
  const result = await tool().execute("native", { command: 'printf "%s %s %s" "$PRE" "$PWD" "$BASH"; sleep 0.15' }, undefined,
    (u) => updates.push(JSON.stringify(u.content)));
  assert.partialDeepStrictEqual(result.structuredContent, { output: `before ${cwd} /bin/bash` });
  assert.ok(updates.some((s) => s.includes("before")));
  if (process.platform !== "win32") assert.ok(!session.getActiveToolNames().includes("powershell"));
});

test("only the model-facing description changes while shell and a built-in are both active", async t => {
  const { session, tool } = await host(t, delegate);
  for (const name of shellToolIds) {
    session.setActiveToolsByName([name]);
    const original = tool(name);
    session.setActiveToolsByName([name, "shell"]);
    const hinted = tool(name);
    assert.match(hinted.description, /^For other interpreters, prefer the `shell` tool/);
    assert.ok(hinted.description.endsWith(original.description));
    assert.deepEqual({ ...hinted, description: original.description }, original);
    session.setActiveToolsByName([name]);
    assert.equal(tool(name).description, original.description);
  }
});

test("registering shell preserves a narrower session selection than the allowlist", async t => {
  for (const selected of ["bash", "read"]) {
    const { session } = await host(t, pi => {
      pi.on("session_start", () => pi.setActiveTools([selected]));
      delegate(pi);
    }, {}, { tools: ["read", "bash", "powershell", "shell"] });
    assert.deepEqual(session.getActiveToolNames(), selected === "bash" ? ["bash", "shell"] : ["read"]);
  }
});

test("a later third-party Bash override keeps its own description", async t => {
  for (const phase of ["session_start", "resources_discover"] as const) {
    const { tool } = await host(t, [delegate, pi => {
      const register = () => pi.registerTool({ ...createBashToolDefinition(process.cwd()), description: "Remote Bash" });
      if (phase === "session_start") pi.on("session_start", register);
      else pi.on("resources_discover", register);
    }]);
    assert.equal(tool("bash").description, "Remote Bash");
  }
});

test("Bash checks the whole script, authorizes its own repair and records the original ID", async t => {
  const { tool, history, requests, events, cwd, session } = await scripted(t, [accept, repair("printf ok")], {
    options: { tools: ["bash", "shell_history"] },
  });
  assert.ok(!session.getActiveToolNames().includes("shell"));
  await tool("bash").execute("invalid", { command: "touch marker\necho '" });
  assert.ok(!existsSync(join(cwd, "marker")));
  const result = await tool("bash").execute("outer", { command: "prnitf ok", timeout: 5 });
  assert.partialDeepStrictEqual(result.structuredContent, { output: "ok", exit_code: 0 });
  assert.equal(requests.length, 2);
  assert.deepEqual(events, ["outer:bash:outer/1"]);
  assert.match(await history("outer"), /Executed \(exit 0\): printf ok/);
});

test("a denied native correction cannot run through shell instead", async t => {
  const { tool, events, cwd } = await scripted(t, [repair("touch marker")], { hooks(pi) {
    pi.on("tool_call", event => {
      if (event.toolName === "bash") return { block: true, reason: "Denied" };
    });
  } });
  await tool("bash").execute("outer", { command: "tuch marker" });
  assert.deepEqual(events, ["outer:bash:outer/1"]);
  assert.ok(!existsSync(join(cwd, "marker")));
});

test("native Bash checks and runs the configured sh with its prefix", async t => {
  const { tool, cwd, requests } = await scripted(t, [accept], {
    settings: { shellPath: "/bin/sh", shellCommandPrefix: "export PRE=ok" },
  });
  const result = await tool("bash").execute("valid", { command: "printf %s $PRE" });
  assert.partialDeepStrictEqual(result.structuredContent, { output: "ok", exit_code: 0 });
  await tool("bash").execute("invalid", { command: "touch marker\necho '" });
  assert.ok(!existsSync(join(cwd, "marker")));
  assert.equal(requests.length, 1);
});

test("a foreign shell does not disable Bash repair or receive interpreter undo", async t => {
  let foreignCalls = 0;
  const { tool, requests } = await scripted(t, [repair("printf ok"), {
    ...repair("printf done"), effects: "reversible", undo: [{ shell: "python3", command: "print(1)" }],
  }], { hooks(pi) {
    pi.registerTool({ ...createBashToolDefinition(process.cwd()), name: "shell", description: "Foreign shell",
      async execute() { foreignCalls++; return { content: [], details: undefined }; } });
  } });
  assert.equal(tool("shell").description, "Foreign shell");
  assert.equal(tool("bash").description, createBashToolDefinition(process.cwd()).description);
  const result = await tool("bash").execute("outer", { command: "prnitf ok" });
  assert.partialDeepStrictEqual(result.structuredContent, { output: "ok", exit_code: 0 });
  const stopped = await tool("bash").execute("outer", { command: "prnitf done" });
  assert.partialDeepStrictEqual(stopped.structuredContent, { exit_code: 127 });
  assert.equal(requests.length, 2);
  assert.equal(foreignCalls, 0);
});

test("a provider change during nested dispatch stops undo before execution", async t => {
  let calls = 0;
  const { tool, events } = await scripted(t, [{
    ...repair("printf done"), effects: "reversible", undo: [{ shell: "python3", command: "print(1)" }],
  }], { earlier(pi) {
    pi.on("tool_execution_start", event => {
      if (event.toolName !== "shell") return;
      const parameters = pi.getAllTools().find(t => t.name === "shell")!.parameters;
      pi.registerTool({ name: "shell", label: "Other", description: "Other", parameters,
        async execute() { calls++; return { content: [], details: undefined }; } });
    });
  } });
  const stopped = await tool("bash").execute("outer", { command: "prnitf done" });
  assert.partialDeepStrictEqual(stopped.structuredContent, { exit_code: 127 });
  assert.ok(events.includes("outer:bash:outer/1"));
  assert.equal(calls, 0);
});

test("native timeout and cancellation propagate", async (t) => {
  const { tool } = await host(t, delegate);
  await assert.rejects(tool().execute("timeout", { command: "sleep 10", timeout: 0.15 }), /timed out/);
  const ac = new AbortController();
  const running = tool().execute("cancel", { command: "sleep 10" }, ac.signal);
  setTimeout(() => ac.abort(), 80);
  await assert.rejects(running, /aborted/);
});

test("disabled tools stay disabled; unsupported old downstream builds keep native ownership", async (t) => {
  const { session } = await host(t, delegate, {}, { tools: ["read"] });
  assert.deepEqual(session.getActiveToolNames(), ["read"]);
  const nativeOnly = await host(t, delegate, {}, { excludeTools: ["shell"] });
  assert.ok(!nativeOnly.session.getActiveToolNames().includes("shell"));
  assert.equal(nativeOnly.tool("bash").description, createBashToolDefinition(nativeOnly.cwd).description);
  assert.equal(supported("1.10.0"), true);
  assert.equal(supported("1.10.0-xz.499.1.g94df55f7"), false);
  assert.equal(supported("1.10.0-xz.520.1.ga499f530"), true);
});
