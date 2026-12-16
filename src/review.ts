import type { SessionManager } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { runMemoryPrivateInquiry, type MemoryPrivateInquiryResult } from "pi-extension-utils/private-inquiry-feedback";

export const SUBMIT_SHELL_REVIEW = "submit_shell_review";
export const MAX_CORRECTIONS = 3;

export const submitShellReviewTool = {
  name: SUBMIT_SHELL_REVIEW,
  description:
    "Finish this private review. ACCEPT a real or unclear failure. REPAIR only an evidenced expression mistake. Call this tool alone.",
  parameters: Type.Object({
    action: Type.Union([Type.Literal("ACCEPT"), Type.Literal("REPAIR")]),
    reason: Type.String({ description: "Short reason for the decision." }),
    command: Type.Optional(Type.String({ description: "Replacement command. Required for REPAIR and forbidden for ACCEPT." })),
    skipCheck: Type.Optional(Type.Boolean({ description: "Skip a further syntax check and review of this replacement only." })),
  }),
};

export type ReviewDecision =
  | { readonly action: "ACCEPT"; readonly reason: string }
  | { readonly action: "REPAIR"; readonly reason: string; readonly command: string; readonly skipCheck: boolean };

export interface ModelReply {
  readonly stopReason?: string;
  readonly content?: ReadonlyArray<{
    readonly type: string;
    readonly id?: string;
    readonly name?: string;
    readonly arguments?: unknown;
    readonly text?: string;
  }>;
  readonly usage?: {
    readonly input: number;
    readonly output: number;
    readonly cacheRead: number;
    readonly cacheWrite: number;
    readonly totalTokens: number;
  };
}

export type InterpretedReply =
  | { readonly ok: true; readonly decision: ReviewDecision; readonly callId: string }
  | { readonly ok: false; readonly error: string; readonly kind: "prose" | "malformed" | "mixed" | "duplicate" | "truncated" | "unknown" };

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function interpretReply(reply: ModelReply): InterpretedReply {
  if (reply.stopReason === "length" || reply.stopReason === "aborted" || reply.stopReason === "error") {
    return { ok: false, kind: "truncated", error: "The private review ended before a complete decision." };
  }
  const calls = (reply.content ?? []).filter((part) => part.type === "toolCall");
  if (calls.length === 0) return { ok: false, kind: "prose", error: "The private review returned prose instead of a decision." };
  if (calls.length > 1) {
    const names = new Set(calls.map((call) => call.name));
    return {
      ok: false,
      kind: names.size === 1 ? "duplicate" : "mixed",
      error: "The private review returned more than one decision.",
    };
  }
  const call = calls[0];
  if (!call || call.name !== SUBMIT_SHELL_REVIEW) {
    return { ok: false, kind: "unknown", error: "The private review called a tool it does not have." };
  }
  const args = call.arguments;
  if (!args || typeof args !== "object") return { ok: false, kind: "malformed", error: "The decision arguments were not an object." };
  const record = args as Record<string, unknown>;
  if (!nonempty(record.reason)) return { ok: false, kind: "malformed", error: "The decision needs a short reason." };
  if (record.action === "ACCEPT") {
    if ("command" in record || "skipCheck" in record) {
      return { ok: false, kind: "malformed", error: "ACCEPT does not take a command or skipCheck." };
    }
    return { ok: true, callId: call.id ?? "review", decision: { action: "ACCEPT", reason: record.reason.trim() } };
  }
  if (record.action === "REPAIR") {
    if (!nonempty(record.command)) return { ok: false, kind: "malformed", error: "REPAIR needs a nonempty command." };
    if (record.skipCheck !== undefined && typeof record.skipCheck !== "boolean") {
      return { ok: false, kind: "malformed", error: "skipCheck must be a boolean." };
    }
    return {
      ok: true,
      callId: call.id ?? "review",
      decision: {
        action: "REPAIR",
        reason: record.reason.trim(),
        command: record.command,
        skipCheck: record.skipCheck === true,
      },
    };
  }
  return { ok: false, kind: "malformed", error: "The decision action must be ACCEPT or REPAIR." };
}

export type ReviewStep =
  | { readonly type: "stop" }
  | { readonly type: "continue"; readonly diagnostic: string };

export async function runCorrectionInquiry<T>(options: {
  readonly signal?: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly openChild: () => SessionManager;
  readonly evidence: string;
  readonly ask: (child: SessionManager) => Promise<ModelReply>;
  readonly apply: (decision: ReviewDecision, callId: string, child: SessionManager) => Promise<ReviewStep>;
}): Promise<MemoryPrivateInquiryResult<T>> {
  return runMemoryPrivateInquiry<T>({
    wholeAttemptLimit: 1,
    ...(options.signal ? { signal: options.signal } : {}),
    isCurrent: options.isCurrent,
    async runAttempt() {
      let child: SessionManager;
      try {
        child = options.openChild();
      } catch (error) {
        return { kind: "setup-error", error: error instanceof Error ? error.message : "Could not open the private review." };
      }
      child.appendMessage({ role: "user", content: options.evidence, timestamp: Date.now() });
      for (;;) {
        if (options.signal?.aborted || !options.isCurrent()) return { kind: "cancelled" };
        const reply = await options.ask(child);
        if (options.signal?.aborted || !options.isCurrent()) return { kind: "cancelled" };
        const interpreted = interpretReply(reply);
        if (!interpreted.ok) return { kind: "invalid", error: interpreted.error, rejection: { kind: "unknown" } };
        const step = await options.apply(interpreted.decision, interpreted.callId, child);
        if (step.type === "stop") return { kind: "decision", decision: undefined as T };
        child.appendMessage(reply as Parameters<SessionManager["appendMessage"]>[0]);
        child.appendMessage({
          role: "toolResult",
          toolCallId: interpreted.callId,
          toolName: SUBMIT_SHELL_REVIEW,
          content: [{ type: "text", text: step.diagnostic }],
          isError: true,
          timestamp: Date.now(),
        });
      }
    },
  });
}
