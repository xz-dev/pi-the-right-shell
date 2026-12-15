import { generateUnifiedPatch, type AgentToolResult } from "@earendil-works/pi-coding-agent";
import { estimateTextTokens } from "./estimate.ts";

const SHORT_COMMAND_TOKENS = 256;
const NOTICE_TOKENS = 1024;

export function resultText(result: AgentToolResult<unknown>): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

export function decorateChangedCommand(
  result: AgentToolResult<unknown>,
  change: { readonly original: string; readonly executed: string; readonly corrections: number; readonly toolCallId: string },
): AgentToolResult<unknown> {
  if (change.original === change.executed) return result;
  const notice = commandNotice(change);
  const body = resultText(result);
  return {
    ...result,
    content: [{ type: "text", text: body ? `${notice}\n\n${body}` : notice }],
  };
}

export function withRestorationWarning(result: AgentToolResult<unknown>, warning: string): AgentToolResult<unknown> {
  const body = resultText(result);
  return {
    ...result,
    content: [{ type: "text", text: body ? `${warning}\n\n${body}` : warning }],
    isError: true,
  };
}

function commandNotice(change: {
  readonly original: string;
  readonly executed: string;
  readonly corrections: number;
  readonly toolCallId: string;
}): string {
  const header = `Ran correction ${change.corrections} of 3.`;
  if (estimateTextTokens(change.executed) <= SHORT_COMMAND_TOKENS) {
    return `${header}\nCommand: ${change.executed}`;
  }
  const diff = generateUnifiedPatch("command", change.original, change.executed, 3);
  const full = `${header}\n${diff}`;
  if (estimateTextTokens(full) <= NOTICE_TOKENS) return full;
  const pointer = `\n\nRemainder: shell_history toolCallId=${change.toolCallId}`;
  const room = NOTICE_TOKENS - estimateTextTokens(pointer) - estimateTextTokens(header) - 1;
  let kept = diff;
  while (kept.length > 0 && estimateTextTokens(kept) > Math.max(1, room)) {
    kept = kept.slice(0, Math.floor(kept.length * 0.8));
  }
  return `${header}\n${kept}${pointer}`;
}
