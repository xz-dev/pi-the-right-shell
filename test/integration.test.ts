import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { createPowerShellToolDefinition } from "@earendil-works/pi-coding-agent";
import { host, isolateHome, workspace } from "./host.ts";
import { preflight } from "../src/preflight.ts";
import { spawnSync } from "node:child_process";

for (const flavor of ["official", "fork"]) for (const jev of [false, true]) {
  if (!jev) test(`real ${flavor} loader releases the private provider timer before exit`, t => {
    if (flavor === "fork" && !process.env.PI_FORK_BIN) return t.skip("Set PI_FORK_BIN to the downstream executable");
    const cwd = workspace(t);
    const args = flavor === "fork" ? [] : [resolve("node_modules/@earendil-works/pi-coding-agent/dist/cli.js")];
    args.push("--offline", "-ne", "-ns", "-np", "-nc", "--no-themes", "--no-session", "-e", resolve("index.ts"),
      "-e", resolve("test/provider.ts"), "--provider", "right-shell-test", "--model", "script", "-p", "probe");
    const child = spawnSync(flavor === "fork" ? process.env.PI_FORK_BIN! : process.execPath, args, {
      cwd, timeout: 20000, encoding: "utf8", env: { HOME: cwd, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR,
        PI_CODING_AGENT_DIR: join(cwd, "agent"), PI_OFFLINE: "1", SHELL_PROBE_PHASE: "cleanup" },
    });
    const ended = Date.now();
    assert.equal(child.status, 0, child.error?.message ?? child.stderr);
    const records = child.stderr.split("\n").filter(s => s.startsWith("PROBE:")).map(s => JSON.parse(s.slice(6)));
    const settled = records.find(r => r.settled);
    assert.ok(settled, child.stderr);
    t.diagnostic(`settled=${settled.settled} retained=${settled.retained} exit=${child.status} after ${ended - settled.settled}ms`);
    assert.equal(records.filter(r => r.opened).length, 1);
    assert.equal(settled.reviews, 2);
    assert.equal(records.find(r => r.id === "probe-cleanup").result.structuredContent.output, "ok");
    assert.equal(settled.retained, 0);
    assert.ok(ended - settled.settled < 5000);
  });
  test(`real ${flavor} loader (Jev ${jev ? "enabled" : "absent"}): repair, preserve failures, resume paged history and unload`, (t) => {
    if (jev && !process.env.PI_JEV_ENTRY) return t.skip("Set PI_JEV_ENTRY to pi-llm-as-jev/src/index.ts");
    const fork = flavor === "fork";
    if (fork && !process.env.PI_FORK_BIN) return t.skip("Set PI_FORK_BIN to the downstream executable");
    const cwd = workspace(t), dir = join(cwd, "sessions"), id = randomUUID();
    if (jev) {
      mkdirSync(join(cwd, "agent"));
      writeFileSync(join(cwd, "agent/llm-as-jev.json"), JSON.stringify({ mode: "llm", model: "right-shell-test/script" }));
    }
    function invoke(phase: string) {
      const command = fork ? process.env.PI_FORK_BIN! : process.execPath;
      const args = fork ? [] : [resolve("node_modules/@earendil-works/pi-coding-agent/dist/cli.js")];
      args.push("--offline", "-ne", "-ns", "-np", "-nc", "--no-themes", "--session-dir", dir, "--session-id", id);
      // A resumed transcript remembers `shell`, not `bash`; the unloaded extension cannot change that selection.
      if (phase === "unload") args.push("--tools", "+bash");
      if (jev && phase !== "unload") args.push("-e", resolve(process.env.PI_JEV_ENTRY!));
      if (phase !== "unload") args.push("-e", resolve("index.ts"));
      args.push("-e", resolve("test/provider.ts"), "--provider", "right-shell-test", "--model", "script", "-p", "probe");
      const result = spawnSync(command, args, { cwd, timeout: 25000, encoding: "utf8", env: {
        HOME: cwd, PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, PI_OFFLINE: "1",
        PI_CODING_AGENT_DIR: join(cwd, "agent"), SHELL_PROBE_PHASE: phase,
      } });
      assert.equal(result.status, 0, result.error?.message ?? result.stderr.slice(-1000));
      const records = result.stderr.split("\n").filter((line) => line.startsWith("PROBE:")).map((line) => JSON.parse(line.slice(6)));
      assert.equal(records[0]?.wrapped, phase !== "unload", result.stderr.slice(0, 600));
      assert.equal(records[0].native, phase === "unload");
      assert.equal(records[0].history, phase !== "unload");
      assert.equal(records[0].owned, fork);
      t.diagnostic(`${phase}: ${records[0].version}`);
      return records.slice(1);
    }
    const records = invoke("load");
    assert.partialDeepStrictEqual(records[0].result.structuredContent, { output: "ok", exit_code: 0 });
    assert.match(records[0].result.content[0].text, /2 corrections/);
    assert.equal(records[1].result.structuredContent.exit_code, 1);
    assert.equal(records[1].result.content.length, 1);
    assert.equal(records[2].result.structuredContent.exit_code, 127);
    assert.match(records[3].result.content[0].text, /replay refused/);
    assert.deepEqual(records.at(-1), { judgments: jev ? 4 : 0, reviews: jev ? 3 : 4 });
    if (fork) for (const direct of [false, true]) {
      const probe = records.find((r) => r.direct === direct);
      assert.ok(probe?.tracked && probe.cancelled && /abort/i.test(JSON.stringify(probe.message)), JSON.stringify(probe));
    }
    const pages = invoke("resume");
    assert.ok(pages.length > 1);
    let next = 1;
    for (const page of pages) {
      assert.equal(page.id, `page-${next}`);
      const text = page.result.content[0].text;
      assert.ok(estimateTextTokens(text) <= 80);
      for (const line of text.split("\n").filter((s: string) => !s.startsWith("[Showing"))) {
        assert.ok(line.startsWith(`${next++}: `), line);
      }
    }
    assert.doesNotMatch(pages.at(-1).result.content[0].text, /Use offset=/);
    assert.equal(invoke("unload").length, 0);
    assert.equal(readFileSync(join(cwd, "log"), "utf8"), "one\n");
    const sessions = readdirSync(dir).filter((file) => file.endsWith(".jsonl"));
    assert.equal(sessions.length, 1);
    const saved = readFileSync(join(dir, sessions[0]), "utf8");
    assert.doesNotMatch(saved, /submit_shell_review|Privately review/);
    assert.equal(saved.match(/"customType":"pi-the-right-shell"/g)?.length, 3);
  });
}

test("PowerShell parser and native result formatter with a real portable engine", async (t) => {
  const engine = process.env.PWSH;
  if (!engine) return t.skip("Set PWSH to an absolute PowerShell path");
  isolateHome(t);
  const cwd = workspace(t);
  // Pi disables its local PowerShell transport on Linux. Supply the engine via its public operations API.
  const { tool } = await host(t, (pi) => {
    pi.registerTool(createPowerShellToolDefinition(cwd, { operations: {
      async exec(command, dir, { onData, signal }) {
        return new Promise((resolve, reject) => {
          execFile(engine, ["-NoProfile", "-NonInteractive", "-Command", command], { cwd: dir, signal, encoding: "buffer" },
            (error, stdout, stderr) => {
              if (error && typeof error.code !== "number") return reject(error);
              onData(Buffer.concat([stdout, stderr]));
              resolve({ exitCode: error ? Number(error.code) : 0 });
            });
        });
      },
    } }));
  }, {}, { cwd, tools: ["powershell"] });
  const command = "Write-Output '你好'";
  assert.equal((await preflight("powershell", command, { cwd, shellPath: engine })).kind, "valid");
  const result = await tool("powershell").execute("pwsh", { command });
  assert.partialDeepStrictEqual(result.structuredContent, { output: "你好\n", exit_code: 0 });
  t.diagnostic(execFileSync(engine, ["--version"], { encoding: "utf8" }).trim());
});
