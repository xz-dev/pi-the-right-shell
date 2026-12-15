import assert from "node:assert/strict";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { estimateTextTokens as officialEstimate } from "@earendil-works/pi-ai/utils/estimate";
import { estimateTextTokens } from "../src/estimate.ts";
import { createShellHistoryTool } from "../src/history-tool.ts";
import { HISTORY_TYPE, HISTORY_VERSION, redact, type HistoryRecord } from "../src/history.ts";
import { continuationNotice, DEFAULT_HISTORY_TOKENS, paginate } from "../src/page.ts";
import { decorateChangedCommand } from "../src/decorate.ts";
import type { AgentToolResult } from "@earendil-works/pi-coding-agent";

function record(toolCallId: string, command: string): HistoryRecord {
  return {
    version: HISTORY_VERSION,
    toolCallId,
    shell: "bash",
    originalCommand: command,
    correctionCount: 1,
    disposition: "repaired",
    steps: [{ kind: "execution", command, exitCode: 0 }],
  };
}

test("token estimates match Pi's estimator", () => {
  for (const sample of ["", "abc", "命令🙂", "a".repeat(5000)]) {
    assert.equal(estimateTextTokens(sample), officialEstimate(sample));
  }
});

test("pages stay inside the budget and reconstruct a long Unicode line", () => {
  const line = `命令${"甲".repeat(4000)}🙂`;
  const budget = 64;
  const pages: string[] = [];
  let offset = 1;
  for (let guard = 0; guard < 1000; guard += 1) {
    const page = paginate([line], budget, offset);
    assert.ok(estimateTextTokens(page) <= budget, page.slice(0, 80));
    pages.push(page);
    if (!continuationNotice(page)) break;
    const match = page.match(/Use offset=(\d+) to continue/);
    assert.ok(match);
    const next = Number(match?.[1]);
    assert.ok(next > offset);
    offset = next;
  }
  assert.equal(continuationNotice(pages.at(-1) ?? ""), false);
  const rebuilt = pages
    .flatMap((page) => page.replace(/\n\n\[Showing lines [\s\S]*$/, "").split("\n"))
    .join("");
  assert.equal(rebuilt, line);
  assert.equal(paginate(["hello"], DEFAULT_HISTORY_TOKENS, 1), "hello");
  assert.match(paginate(["hello"], 0, 1), /maxTokens/);
  assert.match(paginate(["hello"], 8, 0), /offset/);
  assert.match(paginate(["hello"], 8, 4), /past the end/);
  assert.match(paginate([line], 4, 1), /cannot fit/);
});

test("decoration keeps native structured output and bounds a long diff", () => {
  const native: AgentToolResult<unknown> = {
    content: [{ type: "text", text: "(no output)\n\n[Showing lines 1-1 of 9. Full output: /tmp/out]" }],
    details: { truncation: { truncated: true }, fullOutputPath: "/tmp/out" },
    structuredContent: { output: "", truncated: true, full_output_path: "/tmp/out", exit_code: 2, wall_time_seconds: 0.1 },
    isError: true,
  };
  const short = decorateChangedCommand(native, {
    original: "gti status",
    executed: "git status",
    corrections: 1,
    toolCallId: "call-1",
  });
  assert.match(short.content[0]?.type === "text" ? short.content[0].text : "", /Command: git status/);
  assert.equal(short.isError, true);
  assert.deepEqual(short.structuredContent, native.structuredContent);
  assert.deepEqual(short.details, native.details);
  const original = `echo ${"a".repeat(2000)}`;
  const executed = `echo ${"b".repeat(2000)}`;
  const long = decorateChangedCommand(native, { original, executed, corrections: 2, toolCallId: "call-2" });
  const text = long.content[0]?.type === "text" ? long.content[0].text : "";
  const notice = text.split("\n\n(no output)")[0] ?? "";
  assert.ok(estimateTextTokens(notice) <= 1024);
  assert.match(notice, /call-2/);
  assert.equal(decorateChangedCommand(native, { original: "true", executed: "true", corrections: 0, toolCallId: "same" }), native);
});

test("shell_history reads only the current branch and does not append", async () => {
  const session = SessionManager.inMemory("/tmp");
  const tool = createShellHistoryTool();
  const ctx = { cwd: "/tmp", sessionManager: session } as never;
  const empty = await tool.execute("lookup", {}, undefined, undefined, ctx);
  assert.match(empty.content[0]?.type === "text" ? empty.content[0].text : "", /No shell repair history/);
  assert.equal(session.getBranch().length, 0);
  session.appendCustomEntry(HISTORY_TYPE, record("left", "echo left"));
  const sibling = session.getBranch().at(-1)?.id;
  session.appendCustomEntry(HISTORY_TYPE, record("right", redact("token=super-secret-value echo ok")));
  assert.ok(sibling);
  session.branch(sibling as string);
  const listed = await tool.execute("lookup", {}, undefined, undefined, ctx);
  const listText = listed.content[0]?.type === "text" ? listed.content[0].text : "";
  assert.match(listText, /left/);
  assert.equal(listText.includes("right"), false);
  const missing = await tool.execute("lookup", { toolCallId: "right" }, undefined, undefined, ctx);
  assert.match(missing.content[0]?.type === "text" ? missing.content[0].text : "", /No shell history/);
  const found = await tool.execute("lookup", { toolCallId: "left", maxTokens: 512 }, undefined, undefined, ctx);
  assert.match(found.content[0]?.type === "text" ? found.content[0].text : "", /echo left/);
  assert.equal(session.getBranch().filter((entry) => entry.type === "custom").length, 1);
});

test("redact hides known secrets", () => {
  assert.match(redact("AKIAIOSFODNN7EXAMPLE and token=abcd"), /\[redacted\]/);
  assert.equal(redact("AKIAIOSFODNN7EXAMPLE").includes("AKIA"), false);
});
