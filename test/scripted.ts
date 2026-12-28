import type { TestContext } from "node:test";
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxToolCall, type AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionToolContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { install } from "../index.ts";
import { host } from "./host.ts";

export const accept = { action: "ACCEPT", reason: "Genuine failure" };
export const repair = (command: string, skipCheck = false) => ({ action: "REPAIR", command, skipCheck, reason: "Typo", effects: "none" });
type Args = Parameters<typeof fauxToolCall>[1];
export const submission = (args: Args) => fauxAssistantMessage(fauxToolCall("submit_shell_review", args), { stopReason: "toolUse" });
type Request = Parameters<ExtensionToolContext["modelRegistry"]["streamSimple"]>;

export async function scripted(t: TestContext, replies: (Args | AssistantMessage | Promise<AssistantMessage>)[],
  extras: { earlier?: ExtensionFactory; hooks?: ExtensionFactory; options?: Parameters<typeof host>[3]; settings?: Parameters<typeof host>[2] } = {}) {
  const requests: Request[] = [];
  const events: string[] = [];
  const factory: ExtensionFactory = (pi) => {
    pi.on("session_start", (_, ctx) => {
      t.mock.method(ctx.modelRegistry, "streamSimple", (...args: Request) => {
        requests.push(args);
        const stream = createAssistantMessageEventStream();
        const next = replies.shift();
        if (!next) throw new Error("Unexpected review");
        void Promise.resolve(next).then((value) => {
          const reply = "role" in value ? value as AssistantMessage : submission(value);
          stream.end(reply);
        });
        return stream;
      });
    });
    install(pi);
    pi.on("tool_call", (event) => { events.push(`${event.parentToolCallId}:${event.toolName}:${event.toolCallId}`); });
    return extras.hooks?.(pi);
  };
  const fixture = await host(t, extras.earlier ? [extras.earlier, factory] : factory, extras.settings, extras.options);
  // Nested dispatch requires an issuing assistant message, just like a real agent turn.
  fixture.session.agent.state.messages.push(fauxAssistantMessage(fauxToolCall("shell", {}, { id: "outer" })));
  return { ...fixture, requests, events,
    run: (command: string, id = "outer", signal?: AbortSignal) => fixture.tool().execute(id, { command }, signal),
    history: async (toolCallId?: string, maxTokens?: number, offset?: number) => {
      const result = await fixture.tool("shell_history").execute("lookup", { toolCallId, maxTokens, offset });
      return result.content.map((c) => c.type === "text" ? c.text : "").join("\n");
    },
  };
}
