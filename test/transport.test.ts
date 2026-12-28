import assert from "node:assert/strict";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import rightShell from "../index.ts";
import { host } from "./host.ts";

test("an existing provider keeps its shell; native execution is not hidden on conflict", async t => {
  const { session, tool } = await host(t, pi => {
    pi.registerTool({ name: "shell", label: "existing", description: "Other provider", parameters: Type.Object({}),
      async execute() { return { content: [{ type: "text", text: "existing" }], details: {} }; } });
    rightShell(pi);
  });
  assert.ok(session.getActiveToolNames().includes("bash"));
  assert.deepEqual((await tool().execute("existing", {})).content, [{ type: "text", text: "existing" }]);
});

test("unified schema and interactive Bash are independent", async t => {
  const { session, tool } = await host(t, rightShell);
  const names = session.getActiveToolNames();
  assert.ok(names.includes("shell_history") && names.includes("shell"));
  assert.ok(names.includes("bash"));
  assert.partialDeepStrictEqual((await tool("bash").execute("native", { command: "printf ok" })).structuredContent, { output: "ok", exit_code: 0 });
  const schema = tool().parameters as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(schema.properties).sort(), ["check", "command", "shell", "skipCheck", "timeout"]);
  assert.equal((await session.executeBash("printf interactive")).output, "interactive");
});

test("literal uv wrapper and unknown executable receive unmodified argv, stdin and cwd", async t => {
  const { tool, cwd } = await host(t, rightShell, { shellCommandPrefix: "exit 42" });
  const file = join(cwd, "uv");
  writeFileSync(file, `#!${process.execPath}\nconst fs=require('node:fs');console.log(JSON.stringify([process.argv.slice(2), fs.readFileSync(0,'utf8'), process.cwd()]));`, { mode: 0o755 });
  const command = "import requests\nprint(requests.__version__)\n\n";
  for (const shell of [[file, "run", "--with", "requests", "python", "-"], [file, "", "a b", "$(pwd);'"], file]) {
    const result = await tool().execute("uv", { shell, command });
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0,
      output: JSON.stringify([typeof shell === "string" ? [] : shell.slice(1), command, cwd]) + "\n" });
  }
  for (const shell of [[], " ", [""], [file, 1], [file, "\0"], "not-installed-shell-example"]) {
    await assert.rejects(async () => tool().execute("invalid", { shell, command }));
  }
});

test("direct and native backends stream, report exit codes, truncate and stop on timeouts or cancellation", async t => {
  const { tool } = await host(t, rightShell);
  for (const shell of [undefined, ["bash"]]) {
    const updates: unknown[] = [];
    const result = await tool().execute("large", { shell, command: "printf start; sleep 0.15; seq 3000; exit 7", skipCheck: true },
      undefined, u => updates.push(u.content));
    assert.ok(updates.some(u => JSON.stringify(u).includes("start")));
    // Pi truncates model-facing text before it truncates structured output.
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 7, truncated: false });
    assert.partialDeepStrictEqual(result.details, { truncation: { truncated: true } });
    const path = (result.details as { fullOutputPath: string }).fullOutputPath;
    try { assert.match(readFileSync(path, "utf8"), /^start1\n[\s\S]+3000\n$/); } finally { unlinkSync(path); }
    await assert.rejects(tool().execute("timeout", { shell, command: "sleep 10", timeout: 0.15 }), /timed out/);
    await assert.rejects(tool().execute("abort", { shell, command: "sleep 10" }, AbortSignal.timeout(100)), /aborted/);
  }
});
