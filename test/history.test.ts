import assert from "node:assert/strict";
import test from "node:test";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { ExtensionAPI, ExtensionToolContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { decorate, registerHistory, saveTrace, type Trace } from "../src/history.ts";

function makeTrace(toolCallId: string, overrides: Partial<Trace> = {}): Trace {
	return {
		toolCallId,
		shell: "bash",
		original: "gti status",
		steps: ["preflight passed", "executed original command: exit 1", "reviewer repaired a typo"],
		corrections: 1,
		outcome: "repaired",
		...overrides,
	};
}

function traceEntry(id: string, trace: Trace, parentId: string | null = null): SessionEntry {
	return {
		type: "custom",
		customType: "pi-the-right-shell",
		id,
		parentId,
		timestamp: "2026-01-01T00:00:00.000Z",
		data: { version: 2, ...trace },
	};
}

function registerHarness(entries: SessionEntry[]) {
	let tool: any;
	const pi = {
		registerTool(definition: any) {
			tool = definition;
		},
	} as unknown as ExtensionAPI;
	registerHistory(pi);
	assert.equal(tool?.name, "shell_history");
	const ctx = {
		sessionManager: {
			getBranch: () => entries,
		},
	} as unknown as ExtensionToolContext;
	return { tool, ctx };
}

async function queryHistory(tool: any, ctx: ExtensionToolContext, params: Record<string, unknown> = {}) {
	return tool.execute("history-query", params, undefined, undefined, ctx);
}

function resultText(result: any): string {
	return result.content
		.filter((block: any) => block.type === "text")
		.map((block: any) => block.text)
		.join("\n");
}

async function collectPages(tool: any, ctx: ExtensionToolContext, params: Record<string, unknown>, budget: number) {
	const pages: string[] = [];
	let offset = 1;
	for (let guard = 0; guard < 50; guard++) {
		const result = await queryHistory(tool, ctx, { ...params, maxTokens: budget, offset });
		assert.equal(result.isError, undefined, resultText(result));
		const text = resultText(result);
		assert.ok(estimateTextTokens(text) <= budget, `page exceeds budget: ${estimateTextTokens(text)} > ${budget}`);
		pages.push(text);
		const continuation = text.match(/Use offset=(\d+) to continue\./);
		if (!continuation) return pages;
		const nextOffset = Number(continuation[1]);
		assert.ok(nextOffset > offset, "continuation must advance");
		offset = nextOffset;
	}
	assert.fail("pagination did not terminate");
}

function numberedLines(pages: string[]): Array<[number, string]> {
	return pages.flatMap((page) =>
		page
			.split("\n")
			.filter((line) => /^\d+: /.test(line))
			.map((line) => {
				const match = line.match(/^(\d+): (.*)$/);
				assert.ok(match);
				return [Number(match[1]), match[2]] as [number, string];
			}),
	);
}

function hasLoneSurrogate(text: string): boolean {
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(index + 1);
			if (next < 0xdc00 || next > 0xdfff) return true;
			index++;
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return true;
		}
	}
	return false;
}

test("decorate returns an unchanged result object when the command did not change", () => {
	const result = {
		content: [{ type: "text", text: "native output" }],
		details: { native: true },
		structuredContent: { exit_code: 1 },
		isError: true,
	};
	assert.equal(decorate(result, "git status", "git status", 0, "call-1"), result);
});

test("decorate prefixes a short executed command without changing native result data", () => {
	const details = { fullOutputPath: "/tmp/output" };
	const result = {
		content: [{ type: "text", text: "native failure" }],
		details,
		structuredContent: { output: "native failure", exit_code: 2 },
		isError: true,
	};
	const decorated = decorate(result, "gti status", "git status", 1, "call-short");

	assert.notEqual(decorated, result);
	assert.equal(decorated.content.length, 2);
	assert.equal(decorated.content[1].type, "text");
	assert.equal((decorated.content[1] as { text?: string }).text, "native failure");
	assert.match((decorated.content[0] as { text?: string }).text ?? "", /^\[Shell command repaired after 1 correction\./);
	assert.match((decorated.content[0] as { text?: string }).text ?? "", /Executed command:\ngit status/);
	assert.match((decorated.content[0] as { text?: string }).text ?? "", /toolCallId: "call-short"/);
	assert.equal(decorated.structuredContent, result.structuredContent);
	assert.equal(decorated.details, details);
	assert.equal(decorated.isError, true);
});

test("decorate uses one original-to-final unified diff for a long command", () => {
	const original = `echo before\n${"printf original; ".repeat(70)}\necho after`;
	const executed = `echo before\n${"printf executed; ".repeat(70)}\necho after`;
	const result = { content: [{ type: "text", text: "native output" }], details: {} };
	const decorated = decorate(result, original, executed, 2, "call-long");
	const notice = (decorated.content[0] as { text?: string }).text ?? "";

	assert.match(notice, /2 corrections/);
	assert.match(notice, /--- original/);
	assert.match(notice, /\+\+\+ executed/);
	assert.match(notice, /@@/);
	assert.match(notice, /-printf original/);
	assert.match(notice, /\+printf executed/);
	assert.ok(estimateTextTokens(notice) <= 1024);
});

test("decorate bounds a very large diff notice and points to shell_history", () => {
	const original = `echo start\n${"o".repeat(12000)}\necho end`;
	const executed = `echo start\n${"e".repeat(12000)}\necho end`;
	const result = { content: [{ type: "text", text: "native output" }], details: {} };
	const decorated = decorate(result, original, executed, 3, "call-huge");
	const notice = (decorated.content[0] as { text?: string }).text ?? "";

	assert.ok(estimateTextTokens(notice) <= 1024, `notice was ${estimateTextTokens(notice)} tokens`);
	assert.match(notice, /diff truncated/);
	assert.match(notice, /shell_history\(\{ toolCallId: "call-huge" \}\)/);
	assert.equal((decorated.content[1] as { text?: string }).text, "native output");
});

test("saveTrace writes one versioned branch entry and redacts known environment secrets", () => {
	const secret = "test-secret-value-9f27ad";
	process.env.TEST_HISTORY_TOKEN = secret;
	try {
		const appended: Array<[string, unknown]> = [];
		const pi = {
			appendEntry(customType: string, data: unknown) {
				appended.push([customType, data]);
			},
		} as unknown as ExtensionAPI;

		saveTrace(pi, makeTrace("call-secret", {
			original: `echo ${secret}`,
			steps: [`diagnostic contained ${secret}`, "proposal: redacted echo"],
		}));

		assert.equal(appended.length, 1);
		assert.equal(appended[0][0], "pi-the-right-shell");
		const stored = appended[0][1] as Record<string, unknown>;
		assert.deepEqual(Object.keys(stored).sort(), [
			"corrections",
			"original",
			"outcome",
			"shell",
			"steps",
			"toolCallId",
			"version",
		]);
		assert.equal(stored.version, 2);
		assert.equal(stored.toolCallId, "call-secret");
		assert.ok(!JSON.stringify(stored).includes(secret));
		assert.ok(JSON.stringify(stored).includes("[redacted]"));
	} finally {
		delete process.env.TEST_HISTORY_TOKEN;
	}
});

test("saveTrace never throws when session persistence fails", () => {
	const pi = {
		appendEntry() {
			throw new Error("disk full");
		},
	} as unknown as ExtensionAPI;
	assert.doesNotThrow(() => saveTrace(pi, makeTrace("call-write-failure")));
});

test("shell_history reports an empty current branch", async () => {
	const { tool, ctx } = registerHarness([]);
	const result = await queryHistory(tool, ctx);
	assert.equal(result.isError, undefined);
	assert.match(resultText(result), /Shell command history is empty on the current branch/);
});

test("shell_history lists newest summaries first with IDs, shells, outcomes and corrections", async () => {
	const older = traceEntry("entry-old", makeTrace("call-old", { shell: "bash", outcome: "accepted", corrections: 0 }));
	const newer = traceEntry("entry-new", makeTrace("call-new", { shell: "powershell", outcome: "repaired", corrections: 2 }), "entry-old");
	const { tool, ctx } = registerHarness([older, newer]);

	const result = await queryHistory(tool, ctx);
	const text = resultText(result);
	const newIndex = text.indexOf("toolCallId=call-new");
	const oldIndex = text.indexOf("toolCallId=call-old");
	assert.ok(newIndex !== -1 && oldIndex !== -1 && newIndex < oldIndex, text);
	assert.match(text, /toolCallId=call-new shell=powershell outcome=repaired corrections=2/);
	assert.match(text, /toolCallId=call-old shell=bash outcome=accepted corrections=0/);
});

test("shell_history detail renders only the selected call's steps in chronological order", async () => {
	const first = makeTrace("call-a", {
		steps: ["first fact", "second fact", "third fact"],
		outcome: "accepted",
		corrections: 0,
	});
	const other = makeTrace("call-b", { steps: ["other call fact"] });
	const { tool, ctx } = registerHarness([
		traceEntry("entry-a", first),
		traceEntry("entry-b", other, "entry-a"),
	]);

	const result = await queryHistory(tool, ctx, { toolCallId: "call-a" });
	const text = resultText(result);
	assert.match(text, /Shell command history for call call-a/);
	assert.ok(text.indexOf("1. first fact") < text.indexOf("2. second fact"), text);
	assert.ok(text.indexOf("2. second fact") < text.indexOf("3. third fact"), text);
	assert.ok(!text.includes("other call fact"), text);
	assert.ok(!text.includes("call-b"), text);
});

test("shell_history treats an ID absent from the current branch as unknown", async () => {
	const { tool, ctx } = registerHarness([traceEntry("entry-a", makeTrace("call-a"))]);
	const result = await queryHistory(tool, ctx, { toolCallId: "sibling-only" });
	assert.equal(result.isError, true);
	assert.match(resultText(result), /No shell history/);
	assert.match(resultText(result), /current branch/);
});

test("shell_history reconstructs ancestors from the active branch and hides sibling-branch records", async () => {
	const sessionManager = SessionManager.inMemory(process.cwd());
	const pi = {
		appendEntry(customType: string, data: unknown) {
			sessionManager.appendCustomEntry(customType, data);
		},
	} as unknown as ExtensionAPI;

	saveTrace(pi, makeTrace("ancestor-call"));
	const branchPoint = sessionManager.getLeafId();
	assert.ok(branchPoint);
	saveTrace(pi, makeTrace("abandoned-call"));
	sessionManager.branch(branchPoint);
	saveTrace(pi, makeTrace("sibling-call"));

	let tool: any;
	registerHistory({
		registerTool(definition: any) {
			tool = definition;
		},
	} as unknown as ExtensionAPI);
	const ctx = { sessionManager } as unknown as ExtensionToolContext;

	const summary = resultText(await queryHistory(tool, ctx));
	assert.match(summary, /toolCallId=sibling-call/);
	assert.match(summary, /toolCallId=ancestor-call/);
	assert.ok(!summary.includes("abandoned-call"), summary);
	const abandoned = await queryHistory(tool, ctx, { toolCallId: "abandoned-call" });
	assert.equal(abandoned.isError, true);
});

test("shell_history paginates detail output without loss, duplication, or a final notice", async () => {
	const trace = makeTrace("call-paged", {
		original: "echo start",
		steps: Array.from({ length: 24 }, (_, index) => `fact ${index + 1}: concise evidence for the ordered shell repair trace`),
	});
	const { tool, ctx } = registerHarness([traceEntry("entry-paged", trace)]);
	const budget = 180;
	const pages = await collectPages(tool, ctx, { toolCallId: "call-paged" }, budget);

	assert.ok(pages.length > 1, "fixture should require multiple pages");
	assert.match(pages[0], /\[Showing lines 1-\d+ of \d+\. \d+ lines \(~[\d,]+ tokens\) remaining\. Use offset=\d+ to continue\.\]/);
	assert.ok(!pages.at(-1)?.includes("Use offset="), "final page must omit the continuation notice");
	const lines = numberedLines(pages);
	assert.deepEqual(lines.map(([number]) => number), Array.from({ length: lines.length }, (_, index) => index + 1));
	assert.ok(lines.some(([, line]) => line.includes("fact 24")), "last fact was not returned");
});

test("shell_history paginates summaries within the default 1024 estimated-token budget", async () => {
	const entries = Array.from({ length: 100 }, (_, index) =>
		traceEntry(`entry-${index}`, makeTrace(`call-${index}`, {
			shell: index % 2 === 0 ? "bash" : "powershell",
			outcome: "accepted after a genuine nonzero exit",
			corrections: 0,
		}), index === 0 ? null : `entry-${index - 1}`),
	);
	const { tool, ctx } = registerHarness(entries);
	const result = await queryHistory(tool, ctx);
	const text = resultText(result);

	assert.ok(estimateTextTokens(text) <= 1024, `summary was ${estimateTextTokens(text)} tokens`);
	assert.match(text, /Use offset=\d+ to continue\./);

	const smaller = await queryHistory(tool, ctx, { maxTokens: 256 });
	const smallerText = resultText(smaller);
	assert.ok(estimateTextTokens(smallerText) <= 256, `small summary was ${estimateTextTokens(smallerText)} tokens`);
	assert.ok(smallerText.length < text.length, "explicit smaller budget should return less content");
});

test("shell_history splits a long Unicode line only at code-point boundaries", async () => {
	const unicode = `${"abc🚀def🌟".repeat(180)}end-sentinel`;
	const trace = makeTrace("call-unicode", { steps: [`unicode fact ${unicode}`] });
	const { tool, ctx } = registerHarness([traceEntry("entry-unicode", trace)]);
	const pages = await collectPages(tool, ctx, { toolCallId: "call-unicode" }, 140);

	assert.ok(pages.length > 1, "Unicode fixture should span pages");
	for (const page of pages) {
		assert.equal(hasLoneSurrogate(page), false, "page split a surrogate pair");
	}
	assert.ok(!pages.at(-1)?.includes("Use offset="));
	const combined = numberedLines(pages).map(([, line]) => line).join("");
	assert.ok(combined.includes("abc🚀def🌟"), "Unicode text was lost");
	assert.ok(combined.includes("end-sentinel"), "the end of the long line was lost");
});

test("80 tokens includes all 280 characters, but the 281st requires a continuation", async () => {
	const entries = ["a", "b", "c"].map((id) => traceEntry(id, makeTrace(id)));
	const { tool, ctx } = registerHarness(entries);
	const initial = resultText(await queryHistory(tool, ctx));
	const padded = "x".repeat(280 - initial.length);
	entries[0] = traceEntry("a", makeTrace(`a${padded}`));
	const exact = await collectPages(tool, ctx, {}, 80);
	assert.equal(exact.length, 1);
	assert.equal(exact[0].length, 280);
	assert.equal(estimateTextTokens(exact[0]), 80);
	entries[0] = traceEntry("a", makeTrace(`a${padded}x`));
	const over = await collectPages(tool, ctx, {}, 80);
	assert.equal(over.length, 2);
	const full = resultText(await queryHistory(tool, ctx));
	assert.equal(full.length, 281);
	assert.deepEqual(numberedLines(over), numberedLines([full]));
	assert.doesNotMatch(over[1], /Use offset/);
});

test("shell_history returns actionable diagnostics for invalid arguments", async () => {
	const { tool, ctx } = registerHarness([traceEntry("entry-a", makeTrace("call-a"))]);

	for (const params of [{ maxTokens: 0 }, { maxTokens: 1.5 }, { offset: 0 }, { offset: 1.5 }]) {
		const result = await queryHistory(tool, ctx, params);
		assert.equal(result.isError, true);
		assert.match(resultText(result), /positive|integer/);
	}

	const beyondRange = await queryHistory(tool, ctx, { toolCallId: "call-a", offset: 999 });
	assert.equal(beyondRange.isError, true);
	assert.match(resultText(beyondRange), /exceeds the \d+ rendered lines/);

	const tinyBudget = await queryHistory(tool, ctx, { toolCallId: "call-a", maxTokens: 2 });
	assert.equal(tinyBudget.isError, true);
	assert.match(resultText(tinyBudget), /increase maxTokens/);
});
