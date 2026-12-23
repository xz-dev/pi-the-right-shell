import assert from "node:assert/strict";
import test from "node:test";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import { registerShells, supported } from "../src/native.ts";
import { host } from "./host.ts";

const delegate = (pi: Parameters<typeof registerShells>[0]) => registerShells(pi, (call) => call.run());

test("active native shell keeps settings, working directory, renderers and live updates", async (t) => {
  const { session, cwd, tool } = await host(t, delegate, { shellPath: "/bin/bash", shellCommandPrefix: "export PRE=before" });
  const native = createBashToolDefinition(cwd);
  const def = session.getToolDefinition("shell")!;
  assert.ok(!session.getActiveToolNames().includes("bash"));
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
  assert.equal(supported("1.10.0"), true);
  assert.equal(supported("1.10.0-xz.499.1.g94df55f7"), false);
  assert.equal(supported("1.10.0-xz.520.1.ga499f530"), true);
});
