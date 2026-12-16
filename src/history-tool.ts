import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { historyOnBranch, type HistoryRecord } from "./history.ts";
import { DEFAULT_HISTORY_TOKENS, paginate } from "./page.ts";

const historyInput = Type.Object({
  toolCallId: Type.Optional(Type.String({ description: "Original shell tool call id. Omit to list recent calls." })),
  maxTokens: Type.Optional(Type.Integer({ minimum: 1, description: "Estimated token budget for the whole page. Default 1024." })),
  offset: Type.Optional(Type.Integer({ minimum: 1, description: "One-based rendered line to start from. Default 1." })),
});

interface HistoryInput {
  toolCallId?: string;
  maxTokens?: number;
  offset?: number;
}

function summaries(records: readonly HistoryRecord[]): string[] {
  if (records.length === 0) return ["No shell repair history on this branch."];
  return [...records].reverse().map(
    (record) => `${record.toolCallId} ${record.shell} ${record.disposition} corrections=${record.correctionCount}`,
  );
}

function detail(records: readonly HistoryRecord[], toolCallId: string): string[] {
  const record = records.find((item) => item.toolCallId === toolCallId);
  if (!record) return [`No shell history for toolCallId ${toolCallId} on this branch.`];
  const steps = record.steps.map((step) => JSON.stringify(step));
  return [
    `toolCallId: ${record.toolCallId}`,
    `shell: ${record.shell}`,
    `original: ${record.originalCommand}`,
    ...steps,
    `corrections: ${record.correctionCount}`,
    `disposition: ${record.disposition}`,
  ];
}

function invalidPage(text: string): boolean {
  return text.startsWith("maxTokens") || text.startsWith("offset");
}

/** Read-only view of repair records on the current branch. It never runs a command or appends history. */
export function createShellHistoryTool(): ToolDefinition<any, any, any> {
  return {
    name: "shell_history",
    label: "shell history",
    description:
      "Read how a bash or powershell call was reviewed. Omit toolCallId for recent summaries, newest first. Pass toolCallId for that call's chronological steps. maxTokens defaults to 1024 estimated tokens and offset is a one-based rendered line.",
    promptSnippet: "Inspect bash and powershell repair history",
    promptGuidelines: [
      "Use shell_history to read a repair. It does not re-run commands.",
      "Pass the toolCallId from a summary, and offset from the continuation line, to read the rest.",
    ],
    parameters: historyInput,
    async execute(_toolCallId, params: HistoryInput, _signal, _onUpdate, ctx: ExtensionToolContext) {
      const records = historyOnBranch(ctx.sessionManager.getBranch() as Parameters<typeof historyOnBranch>[0]);
      const lines = params.toolCallId ? detail(records, params.toolCallId) : summaries(records);
      const text = paginate(lines, params.maxTokens ?? DEFAULT_HISTORY_TOKENS, params.offset ?? 1);
      return {
        content: [{ type: "text", text }],
        details: undefined,
        ...(invalidPage(text) ? { isError: true } : {}),
      };
    },
  };
}
