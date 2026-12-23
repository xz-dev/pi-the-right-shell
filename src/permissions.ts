import { AsyncLocalStorage } from "node:async_hooks";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { Call, Result } from "./wrap.ts";
import type { ShellInput as Input } from "./schema.ts";

interface Pending {
  parent: Call;
  session: string;
  input: Input;
  id?: string;
  consumed: boolean;
  execute(call: Call): Promise<Result>;
}

function matches(expected: Input, actual: Partial<Input>) {
  return actual.command === expected.command && actual.timeout === expected.timeout &&
    actual.skipCheck === undefined && Object.keys(actual).every((k) => k === "command" || k === "timeout");
}

export function permissions(pi?: ExtensionAPI) {
  const dispatch = new AsyncLocalStorage<Pending>();
  pi?.on("tool_call", (event, ctx) => {
    const op = dispatch.getStore();
    if (!op || event.parentToolCallId !== op.parent.id || event.toolName !== op.parent.shell) return;
    if (op.consumed || op.id || ctx.sessionManager.getSessionId() !== op.session || !matches(op.input, event.input)) {
      return { block: true, reason: "Shell replacement authorization changed" };
    }
    op.id = event.toolCallId;
  });
  return {
    reenter(call: Call) {
      const op = dispatch.getStore();
      if (!op || (op.id && call.id !== op.id)) return;
      if (!op.id || op.consumed || call.shell !== op.parent.shell || !matches(op.input, call.input) ||
          call.ctx.sessionManager.getSessionId() !== op.session) {
        throw new Error("Unconfirmed shell replacement authorization");
      }
      op.consumed = true;
      return dispatch.exit(() => op.execute(call));
    },
    async request(parent: Call, command: string, signal: AbortSignal, execute: Pending["execute"]) {
      if (!pi) return; // A standalone wrapper cannot observe host permission events.
      const input: Input = { command };
      if (parent.input.timeout !== undefined) input.timeout = parent.input.timeout;
      const op: Pending = { parent, input, session: parent.ctx.sessionManager.getSessionId(), consumed: false, execute };
      try {
        const outcome = await dispatch.run(op, () => parent.ctx.executeTool(parent.shell, { ...input },
          { signal, onUpdate: parent.update }));
        return op.consumed ? outcome : undefined;
      } finally {
        op.consumed = true;
      }
    },
  };
}
