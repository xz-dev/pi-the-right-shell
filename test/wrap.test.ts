import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { assertNativeResult } from "./row.ts";
import { nativeShellInput } from "../src/schema.ts";
import { createWrappedShellTool, type WrappedShellOptions } from "../src/wrap.ts";

const hooks: WrappedShellOptions["hooks"] = {
  appendEntry: () => {},
  appendUsage: () => {},
  getThinkingLevel: () => "off" as const,
  blockImages: () => false,
};

const ctx = {
  cwd: "",
  sessionManager: {
    getSessionId: () => "session",
    getSessionFile: () => undefined,
  },
} as ExtensionToolContext;

function textOf(result: { content: ReadonlyArray<{ type: string; text?: string }> }): string {
  return result.content.map((part) => (part.type === "text" ? part.text ?? "" : "")).join("");
}

test("skipCheck is optional and is not forwarded to the backend", () => {
  assert.deepEqual(nativeShellInput({ command: "pwd" }), { command: "pwd" });
  assert.deepEqual(nativeShellInput({ command: "pwd", timeout: 3 }), { command: "pwd", timeout: 3 });
  assert.deepEqual(nativeShellInput({ command: "pwd", skipCheck: true }), { command: "pwd" });
  assert.deepEqual(nativeShellInput({ command: "pwd", skipCheck: false, timeout: 1 }), {
    command: "pwd",
    timeout: 1,
  });
});

test("wrapped schemas keep native command and timeout fields and add skipCheck", () => {
  for (const shell of ["bash", "powershell"] as const) {
    const native =
      shell === "bash" ? createBashToolDefinition("/tmp") : createPowerShellToolDefinition("/tmp");
    const wrapped = createWrappedShellTool(shell, { cwd: "/tmp", hooks });
    assert.equal(wrapped.name, native.name);
    assert.equal(wrapped.label, native.label);
    assert.equal(wrapped.description, native.description);
    assert.equal(wrapped.promptSnippet, native.promptSnippet);
    assert.deepEqual(wrapped.promptGuidelines, native.promptGuidelines);
    assert.equal(wrapped.renderCall?.toString(), native.renderCall?.toString());
    assertNativeResult(wrapped, native);
    assert.equal(wrapped.renderShell, native.renderShell);
    const nativeProps = (native.parameters as { properties: Record<string, unknown> }).properties;
    const wrappedProps = (wrapped.parameters as { properties: Record<string, unknown> }).properties;
    assert.deepEqual(wrappedProps.command, nativeProps.command);
    assert.deepEqual(wrappedProps.timeout, nativeProps.timeout);
    assert.equal(Type.Object({ skipCheck: Type.Optional(Type.Boolean()) }).type, "object");
    assert.equal(typeof wrappedProps.skipCheck, "object");
    assert.deepEqual((wrapped.parameters as { required?: string[] }).required, ["command"]);
  }
});

test("bash wrapper matches native cwd, prefix, timeout, streaming, and cancellation", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "right-shell-"));
  try {
    const options = { cwd, shellPath: "/bin/bash", commandPrefix: "printf 'PFX\\n'" };
    const native = createBashToolDefinition(cwd, options);
    const wrapped = createWrappedShellTool("bash", { ...options, hooks });
    const command = "pwd";
    const nativeUpdates: string[] = [];
    const wrappedUpdates: string[] = [];
    const nativeResult = await native.execute(
      "native",
      { command },
      undefined,
      (update) => {
        nativeUpdates.push(textOf(update));
      },
      { ...ctx, cwd },
    );
    const wrappedResult = await wrapped.execute(
      "wrapped",
      { command, skipCheck: false },
      undefined,
      (update) => {
        wrappedUpdates.push(textOf(update));
      },
      { ...ctx, cwd },
    );
    assert.equal(textOf(wrappedResult), textOf(nativeResult));
    assert.match(textOf(wrappedResult), /PFX/);
    assert.match(textOf(wrappedResult), new RegExp(cwd.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.ok(wrappedUpdates.length > 0);
    assert.equal(wrappedUpdates.at(-1), nativeUpdates.at(-1));

    const slow = "sleep 5";
    await assert.rejects(
      wrapped.execute("timeout", { command: slow, timeout: 1 }, undefined, undefined, { ...ctx, cwd }),
      /timed out after 1 seconds/,
    );
    const controller = new AbortController();
    const pending = wrapped.execute("cancel", { command: slow }, controller.signal, undefined, { ...ctx, cwd });
    await new Promise((resolve) => setTimeout(resolve, 200));
    controller.abort();
    await assert.rejects(pending, /Command aborted/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("explicit skipCheck runs the native backend once and does not stick", async () => {
  let calls = 0;
  const operations = {
    exec: async (command: string) => {
      calls += 1;
      assert.equal(command.includes("skipCheck"), false);
      return { exitCode: command.includes("fail") ? 2 : 0 };
    },
  };
  const wrapped = createWrappedShellTool("bash", {
    cwd: "/tmp",
    bash: { operations, commandPrefix: "prefix" },
    hooks,
  });
  const failed = await wrapped.execute(
    "once",
    { command: "fail", skipCheck: true },
    undefined,
    undefined,
    ctx,
  );
  assert.equal(calls, 1);
  assert.equal(failed.isError, true);
  assert.equal((failed.structuredContent as { exit_code: number }).exit_code, 2);
  await wrapped.execute("next", { command: "ok" }, undefined, undefined, ctx);
  await wrapped.execute("third", { command: "ok", skipCheck: false }, undefined, undefined, ctx);
  assert.equal(calls, 3);
});
