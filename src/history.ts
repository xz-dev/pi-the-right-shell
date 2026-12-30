import { createTwoFilesPatch } from "diff";
import type { ExtensionAPI, SessionEntry } from "@earendil-works/pi-coding-agent";
// Pi 1.10 counts UTF-16 units. Managed installs omit the pi-ai peer and jiti aliases its root.
function estimateTextTokens(text: string) {
	return Math.ceil(text.length / 3.5);
}
import { Type } from "typebox";

export type Trace = {
	toolCallId: string;
	shell: string;
	original: string;
	steps: string[];
	corrections: number;
	outcome: string;
};

export const HISTORY_TYPE = "pi-the-right-shell";
const HISTORY_VERSION = 2;
const DEFAULT_MAX_TOKENS = 1024;
const SHORT_COMMAND_TOKENS = 256;
const NOTICE_TOKEN_LIMIT = 1024;
// Leaves room for line numbers and the longest continuation footer when wrapping a logical line.
const WRAP_RESERVE_TOKENS = 36;
const REDACTED = "[redacted]";

export type StoredTrace = Trace & { version: typeof HISTORY_VERSION };

function isSecretEnvironmentName(name: string): boolean {
	return /(?:SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|(?:^|[_-])(?:API[_-]?|PRIVATE[_-]?|ACCESS[_-]?)?KEY(?:$|[_-]))/i.test(name);
}

export function redactKnownSecrets(value: string): string {
	let redacted = value;
	const secrets = Object.entries(process.env)
		.filter(([name, secret]) => isSecretEnvironmentName(name) && typeof secret === "string" && secret.length > 0)
		.map(([, secret]) => secret as string)
		.sort((a, b) => b.length - a.length);
	for (const secret of secrets) {
		redacted = redacted.split(secret).join(REDACTED);
	}
	return redacted
		.replace(/AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, REDACTED)
		.replace(/(api[_-]?key|secret|token|password)\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/gi, "$1=[redacted]");
}

export function saveTrace(pi: { appendEntry(type: string, data: StoredTrace): void }, trace: Trace): void {
	try {
		const stored: StoredTrace = {
			version: HISTORY_VERSION,
			toolCallId: trace.toolCallId,
			shell: redactKnownSecrets(trace.shell),
			original: redactKnownSecrets(trace.original),
			steps: trace.steps.map((step) => redactKnownSecrets(step)),
			corrections: trace.corrections,
			outcome: redactKnownSecrets(trace.outcome),
		};
		pi.appendEntry(HISTORY_TYPE, stored);
	} catch {
		// History is evidence only; a storage failure must not affect shell execution.
	}
}

function fitTextToTokens(text: string, tokenBudget: number): string {
	if (tokenBudget <= 0) return "";
	if (estimateTextTokens(text) <= tokenBudget) return text;
	let low = 0;
	let high = text.length;
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if (estimateTextTokens(text.slice(0, middle)) <= tokenBudget) {
			low = middle;
		} else {
			high = middle - 1;
		}
	}
	if (low > 0 && low < text.length) {
		const previous = text.charCodeAt(low - 1);
		const next = text.charCodeAt(low);
		if (previous >= 0xd800 && previous <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
			low--;
		}
	}
	return text.slice(0, low);
}

function correctionLabel(corrections: number): string {
	return corrections === 1 ? "1 correction" : `${corrections} corrections`;
}

export function decorate<T extends { content: Array<{ type: string }> }>(
	result: T,
	original: string,
	executed: string,
	corrections: number,
	toolCallId: string,
): T {
	if (original === executed) return result;

	const historyReference = `shell_history({ toolCallId: ${JSON.stringify(toolCallId)} })`;
	let notice: string;
	if (estimateTextTokens(executed) <= SHORT_COMMAND_TOKENS) {
		notice = [
			`[Shell command repaired after ${correctionLabel(corrections)}.`,
			"Executed command:",
			executed,
			`History: ${historyReference}]`,
		].join("\n");
	} else {
		const patch = createTwoFilesPatch("original", "executed", original, executed, undefined, undefined, { context: 3 });
		const prefix = `[Shell command repaired after ${correctionLabel(corrections)}. Unified diff from original to executed command:\n`;
		notice = `${prefix}${patch}\nHistory: ${historyReference}]`;
		if (estimateTextTokens(notice) > NOTICE_TOKEN_LIMIT) {
			const suffix = `\ndiff truncated; use ${historyReference} for the complete command and trace.]`;
			const patchBudget = NOTICE_TOKEN_LIMIT - estimateTextTokens(prefix) - estimateTextTokens(suffix);
			const preview = fitTextToTokens(patch, patchBudget);
			notice = `${prefix}${preview}${suffix}`;
		}
	}

	return {
		...result,
		content: [{ type: "text", text: notice }, ...result.content],
	};
}

function isStoredTrace(data: unknown): data is StoredTrace {
	if (typeof data !== "object" || data === null) return false;
	const candidate = data as Partial<StoredTrace>;
	return (
		candidate.version === HISTORY_VERSION &&
		typeof candidate.toolCallId === "string" &&
		candidate.toolCallId.length > 0 &&
		typeof candidate.shell === "string" &&
		typeof candidate.original === "string" &&
		Array.isArray(candidate.steps) &&
		candidate.steps.every((step) => typeof step === "string") &&
		Number.isInteger(candidate.corrections) &&
		(candidate.corrections as number) >= 0 &&
		typeof candidate.outcome === "string"
	);
}

function branchTraces(entries: SessionEntry[]): StoredTrace[] {
	const traces: StoredTrace[] = [];
	for (const entry of entries) {
		if (entry.type !== "custom" || entry.customType !== HISTORY_TYPE) continue;
		const record = entry.data as Record<string, unknown> | undefined;
		if (isStoredTrace(record)) {
			traces.push(record);
		} else if (record?.version === 1 && typeof record.original === "string") {
			// Unified-shell previews already used text steps before version 2.
			const preview = { ...record, version: HISTORY_VERSION };
			if (isStoredTrace(preview)) traces.push(preview);
		} else if (record?.version === 1 && Array.isArray(record.steps)) {
			// v1 stored structured steps. Project them for this read only; never rewrite the session.
			const converted = { version: HISTORY_VERSION, toolCallId: record.toolCallId, shell: record.shell,
				original: record.originalCommand, outcome: record.disposition, corrections: record.correctionCount,
				steps: record.steps.map((step: unknown) => JSON.stringify(step)) };
			if (isStoredTrace(converted)) traces.push(converted);
		}
	}
	return traces;
}

function pushMultiline(lines: string[], prefix: string, value: string, continuationPrefix: string): void {
	const parts = value.split(/\r\n|\r|\n/);
	for (let index = 0; index < parts.length; index++) {
		lines.push(`${index === 0 ? prefix : continuationPrefix}${parts[index]}`);
	}
}

function singleLine(value: string): string {
	return value.replace(/\r\n|\r|\n/g, "\\n");
}

function renderSummaryLines(traces: StoredTrace[]): string[] {
	if (traces.length === 0) return ["Shell command history is empty on the current branch."];
	const lines = ["Shell command history (newest first)"];
	for (const trace of [...traces].reverse()) {
		lines.push(
			`toolCallId=${singleLine(trace.toolCallId)} shell=${singleLine(trace.shell)} outcome=${singleLine(trace.outcome)} corrections=${trace.corrections}`,
		);
	}
	return lines;
}

function renderDetailLines(trace: StoredTrace): string[] {
	const lines = [
		`Shell command history for call ${singleLine(trace.toolCallId)}`,
		`shell: ${singleLine(trace.shell)}`,
		`outcome: ${singleLine(trace.outcome)}`,
		`corrections: ${trace.corrections}`,
	];
	pushMultiline(lines, "original command: ", trace.original, "  ");
	if (trace.steps.length === 0) {
		lines.push("steps: none recorded");
	} else {
		lines.push("steps:");
		for (let index = 0; index < trace.steps.length; index++) {
			pushMultiline(lines, `${index + 1}. `, trace.steps[index], "  ");
		}
	}
	return lines;
}

function splitLongLine(line: string, tokenBudget: number): string[] {
	if (estimateTextTokens(line) <= tokenBudget) return [line];
	const segments: string[] = [];
	let position = 0;
	while (position < line.length) {
		const remaining = line.slice(position);
		const segment = fitTextToTokens(remaining, tokenBudget);
		if (segment.length === 0) {
			// One code point always makes progress, even for an unrealistically small budget.
			const firstCodePointLength = remaining.charCodeAt(0) >= 0xd800 && remaining.charCodeAt(0) <= 0xdbff ? 2 : 1;
			segments.push(remaining.slice(0, firstCodePointLength));
			position += firstCodePointLength;
		} else {
			segments.push(segment);
			position += segment.length;
		}
	}
	return segments;
}

function wrapLogicalLines(lines: string[], maxTokens: number): string[] {
	const lineTokenBudget = Math.max(1, maxTokens - WRAP_RESERVE_TOKENS);
	return lines.flatMap((line) => splitLongLine(line, lineTokenBudget));
}

function formatNumber(value: number): string {
	return String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function pageWithFooter(numberedLines: string[], start: number, count: number): string {
	const end = start + count;
	const body = numberedLines.slice(start, end).join("\n");
	const remainingLines = numberedLines.length - end;
	const remainingText = numberedLines.slice(end).join("\n");
	const remainingTokens = estimateTextTokens(remainingText);
	const footer = `[Showing lines ${start + 1}-${end} of ${numberedLines.length}. ${remainingLines} lines (~${formatNumber(remainingTokens)} tokens) remaining. Use offset=${end + 1} to continue.]`;
	return `${body}\n${footer}`;
}

function paginate(logicalLines: string[], maxTokens: number, offset: number): { text?: string; error?: string } {
	const number = (lines: string[]) => lines.map((line, i) => `${i + 1}: ${line}`);
	let numberedLines = number(logicalLines);
	if (estimateTextTokens(numberedLines.join("\n")) > maxTokens) {
		numberedLines = number(wrapLogicalLines(logicalLines, maxTokens));
	}
	const total = numberedLines.length;
	if (offset > total) {
		return { error: `offset ${offset} exceeds the ${total} rendered lines for this history view; use an offset from 1 to ${total}.` };
	}

	const start = offset - 1;
	const remainingCount = total - start;
	const completeText = numberedLines.slice(start).join("\n");
	if (estimateTextTokens(completeText) <= maxTokens) return { text: completeText };

	let low = 0;
	let high = remainingCount - 1;
	let count = 0;
	while (low <= high) {
		const middle = Math.ceil((low + high) / 2);
		if (middle > 0 && estimateTextTokens(pageWithFooter(numberedLines, start, middle)) <= maxTokens) {
			count = middle;
			low = middle + 1;
		} else {
			high = middle - 1;
		}
	}
	while (count > 0 && estimateTextTokens(pageWithFooter(numberedLines, start, count)) > maxTokens) count--;
	while (
		count < remainingCount - 1 &&
		estimateTextTokens(pageWithFooter(numberedLines, start, count + 1)) <= maxTokens
	) {
		count++;
	}

	if (count === 0) {
		return {
			error: `maxTokens ${maxTokens} is too small for even one rendered line and its required continuation notice; increase maxTokens.`,
		};
	}
	return { text: pageWithFooter(numberedLines, start, count) };
}

function errorResult(text: string) {
	return {
		content: [{ type: "text" as const, text }],
		details: {},
		isError: true,
	};
}

export function registerHistory(pi: ExtensionAPI): void {
	pi.registerTool({
		name: "shell_history",
		label: "Shell History",
		description:
			"Read branch-local shell command review and repair history. Without toolCallId, lists recent calls newest first; with toolCallId, renders that call's chronological trace. This tool is read-only.",
		promptSnippet: "Inspect shell command review and repair history",
		promptGuidelines: [
			"Use shell_history when you need evidence about how a shell command was checked, repaired, executed, or restored; do not use it as permission to run a command again.",
		],
		annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
		parameters: Type.Object({
			toolCallId: Type.Optional(Type.String({ minLength: 1, description: "Original shell tool call ID to inspect" })),
			maxTokens: Type.Optional(
				Type.Integer({ minimum: 1, description: "Estimated token budget for the complete page (default 1024)" }),
			),
			offset: Type.Optional(Type.Integer({ minimum: 1, description: "One-based rendered line offset (default 1)" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const maxTokens = params.maxTokens ?? DEFAULT_MAX_TOKENS;
			const offset = params.offset ?? 1;
			if (!Number.isInteger(maxTokens) || maxTokens < 1) {
				return errorResult("maxTokens must be a positive integer; increase maxTokens or omit it to use the default 1024.");
			}
			if (!Number.isInteger(offset) || offset < 1) {
				return errorResult("offset must be a positive one-based integer; use offset=1 for the first page.");
			}
			if (params.toolCallId !== undefined && params.toolCallId.length === 0) {
				return errorResult("toolCallId must be nonempty when provided.");
			}

			const traces = branchTraces(ctx.sessionManager.getBranch());
			let logicalLines: string[];
			if (params.toolCallId === undefined) {
				logicalLines = renderSummaryLines(traces);
			} else {
				const trace = traces.find((candidate) => candidate.toolCallId === params.toolCallId);
				if (!trace) {
					return errorResult(
						`No shell history for toolCallId ${JSON.stringify(params.toolCallId)} exists on the current branch.`,
					);
				}
				logicalLines = renderDetailLines(trace);
			}

			const page = paginate(logicalLines, maxTokens, offset);
			if (page.error) return errorResult(page.error);
			return {
				content: [{ type: "text", text: page.text ?? "" }],
				details: {},
			};
		},
	});
}
