import assert from "node:assert/strict";
import test from "node:test";
import { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import delegate from "../index.ts";
import { host } from "./host.ts";

test("active native shell keeps settings, working directory, renderers and live updates", async (t) => {
  const { session, cwd, tool } = await host(t, delegate, { shellPath: "/bin/bash", shellCommandPrefix: "export PRE=before" });
  const native = createBashToolDefinition(cwd);
  const def = session.getToolDefinition("bash")!;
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

test("disabled tools stay disabled", async (t) => {
  const { session } = await host(t, delegate, {}, { tools: ["read"] });
  assert.deepEqual(session.getActiveToolNames(), ["read"]);
});
