import assert from "node:assert/strict";
import test from "node:test";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import { registerShells, supported } from "../src/native.ts";
import { shellToolIds } from "../src/ownership.ts";
import { host } from "./host.ts";

const delegate = (pi: Parameters<typeof registerShells>[0]) => registerShells(pi, (call) => call.run());

test("active native shell keeps settings, working directory, renderers and live updates", async (t) => {
  const { session, cwd, tool } = await host(t, delegate, { shellPath: "/bin/bash", shellCommandPrefix: "export PRE=before" });
  const native = createBashToolDefinition(cwd);
  const def = session.getToolDefinition("shell")!;
  assert.ok(session.getActiveToolNames().includes("bash"));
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
  const { tool } = await host(t, pi => {
    delegate(pi);
    pi.on("session_start", (_, ctx) => {
      pi.registerTool({ ...createBashToolDefinition(ctx.cwd), description: "Remote Bash" });
    });
  });
  assert.equal(tool("bash").description, "Remote Bash");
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
