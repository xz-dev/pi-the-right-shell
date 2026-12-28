import { AsyncLocalStorage } from "node:async_hooks";
import { isDeepStrictEqual } from "node:util";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Call, Input, Result } from "./native.ts";

interface Pending {
  tool: string;
  parent: Call;
  session: string;
  input: Input;
  id?: string;
  consumed: boolean;
  execute(call: Call): Promise<Result>;
}

export function permissions(pi?: ExtensionAPI) {
  const dispatch = new AsyncLocalStorage<Pending>();
  pi?.on("tool_call", (event, ctx) => {
    const op = dispatch.getStore();
    if (!op || event.parentToolCallId !== op.parent.id || event.toolName !== op.tool) return;
    if (op.parent.ownsTool && !op.parent.ownsTool(op.tool)) return { block: true, reason: "Shell provider changed" };
    if (op.consumed || op.id || ctx.sessionManager.getSessionId() !== op.session || !isDeepStrictEqual(op.input, event.input)) {
      return { block: true, reason: "Shell authorization changed" };
    }
    op.id = event.toolCallId;
  });
  return {
    reenter(call: Call) {
      const op = dispatch.getStore();
      if (!op || (op.id && call.id !== op.id)) return;
      if (!op.id || op.consumed || (call.nativeTool ?? "shell") !== op.tool || !isDeepStrictEqual(op.input, call.input) ||
          call.ctx.cwd !== op.parent.ctx.cwd || call.ctx.sessionManager.getSessionId() !== op.session) {
        throw new Error("Unconfirmed shell authorization");
      }
      op.consumed = true;
      return dispatch.exit(() => op.execute(call));
    },
    async request(parent: Call, role: "replacement" | "checker" | "undo", input: Input, signal: AbortSignal,
      execute: Pending["execute"]) {
      if (!pi) return; // A standalone wrapper cannot observe host permission events.
      signal.throwIfAborted();
      // The callback fixes the operation; never accept a role or authorization token from the model.
      const tool = parent.nativeTool && input.shell === undefined ? parent.nativeTool : "shell";
      if (parent.ownsTool && !parent.ownsTool(tool)) return;
      const op: Pending = { tool, parent, input: structuredClone(input), session: parent.ctx.sessionManager.getSessionId(), consumed: false, execute };
      try {
        const outcome = await dispatch.run(op, () => parent.ctx.executeTool(tool, structuredClone(input),
          { signal, onUpdate: role === "replacement" ? parent.update : undefined }));
        return op.consumed ? outcome : undefined;
      } finally {
        op.consumed = true;
      }
    },
  };
}
