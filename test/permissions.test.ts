import assert from "node:assert/strict";
import test from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Call } from "../src/native.ts";
import { permissions } from "../src/permissions.ts";

test("nested authorization expires on return even if the hook admitted a delayed call", async () => {
  let hook: (event: object, ctx: object) => unknown;
  const auth = permissions({ on(_name: string, fn: typeof hook) { hook = fn; } } as ExtensionAPI);
  const input = { command: "print(1)", shell: ["python3", "-"] };
  const result = { content: [], details: undefined };
  let runs = 0;
  const release = Promise.withResolvers<void>();
  let late: Promise<void> | undefined;
  const ctx = {
    cwd: process.cwd(), sessionManager: { getSessionId: () => "session" },
    async executeTool() {
      const nested = { id: "parent/1", ctx, input } as unknown as Call;
      assert.equal(hook({ parentToolCallId: "parent", toolCallId: nested.id, toolName: "shell", input }, ctx), undefined);
      assert.equal(auth.reenter({ ...nested, id: "old/1" }), undefined);
      late = release.promise.then(() => { assert.throws(() => auth.reenter(nested), /Unconfirmed/); });
      return { result, isError: false };
    },
  };
  const parent = { id: "parent", ctx } as unknown as Call;
  const outcome = await auth.request(parent, "replacement", input, new AbortController().signal, async () => { runs++; return result; });
  assert.equal(outcome, undefined);
  release.resolve();
  await late;
  assert.equal(runs, 0);
});
