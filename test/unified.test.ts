import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { accept, repair, scripted } from "./scripted.ts";
import type { JudgeRequest } from "../src/jev.ts";

const key = Symbol.for("pi-llm-as-jev:service");
const services = globalThis as Record<symbol, unknown>;
function verdict(t: test.TestContext, choice: string) {
  const requests: JudgeRequest[] = [];
  services[key] = { version: 2, async judge(request: JudgeRequest) {
    requests.push(request);
    return { backend: "llm", model: "offline/test", stopReason: "stop", dropped: [],
      answers: { verdict: { type: "choice", choice, confidence: 1, probabilities: { [choice]: 1 } } } };
  } };
  t.after(() => { delete services[key]; });
  return requests;
}

test("runtime review without a checker: Jev accepts without main-model generation", async (t) => {
  const judgments = verdict(t, "ACCEPT");
  const { tool, requests, history } = await scripted(t, []);
  for (const [id, command, skipCheck] of [["ok", "true", false], ["bypass", "false", true], ["failed", "false", false]] as const) {
    const result = await tool().execute(id, { command, shell: ["bash"], skipCheck });
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: command === "true" ? 0 : 1 });
  }
  assert.equal(requests.length, 0);
  assert.equal(judgments.length, 1);
  assert.match(await history("failed"), /No checker selected[\s\S]*Jev: ACCEPT/);
});

test("both reviewers see the effective default prefix but explicit argv does not inherit it", async (t) => {
  const judgments = verdict(t, "REWRITE");
  const { run, tool, requests, cwd } = await scripted(t, [{ ...repair("printf ok"), effects: "unknown" }, accept],
    { settings: { shellPath: "/bin/bash", shellCommandPrefix: "printf x >> log" } });
  assert.partialDeepStrictEqual((await run("prnitf ok")).structuredContent, { exit_code: 127 });
  await tool().execute("explicit", { shell: ["bash"], command: "false" });
  for (const item of [judgments[0].state, requests[0][1].messages.at(-1)]) {
    assert.match(JSON.stringify(item), /printf x >> log/);
    assert.match(JSON.stringify(item), /\/bin\/bash/);
  }
  for (const item of [judgments[1].state, requests[1][1].messages.at(-1)]) assert.doesNotMatch(JSON.stringify(item), /printf x >> log/);
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "x");
});

test("Jev requests Python rewrite, main model supplies the actual correction", async (t) => {
  const judgments = verdict(t, "REWRITE");
  const { tool, requests, history } = await scripted(t, [repair("print(42)")]);
  const result = await tool().execute("outer", { shell: "python3", command: "pritn(42)" });
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "42\n" });
  assert.equal(judgments.length, 1);
  assert.equal(requests.length, 1);
  const trace = await history("outer");
  assert.match(trace, /Interpreter argv: \["python3","-"\]/);
  assert.match(trace, /Executed \(exit 1\): pritn\(42\)[\s\S]+Jev: REWRITE[\s\S]+Proposal 1: print\(42\)[\s\S]+Effects: none[\s\S]+Executed \(exit 0\): print\(42\)/);
});

const check = ["bash", "-c", 'text=$(cat); echo "$text" >> log; test "$text" = "printf ok"'];
for (const mode of ["success", "deny", "unknown", "reject again"]) {
  test(`effectful checker: ${mode}`, async (t) => {
    const next = mode === "reject again" ? "prntf ok" : "printf ok";
    const plan = mode === "unknown" ? { ...repair(next), effects: "unknown" } :
      { ...repair(next), effects: "reversible", undo: { command: "rm log" } };
    const { tool, cwd, history, requests } = await scripted(t, [plan, accept], { hooks(pi) {
      pi.on("tool_call", (event) => {
        if (mode === "deny" && event.parentToolCallId === "outer/2" && "shell" in event.input) return { block: true, reason: "no recheck" };
      });
    } });
    const result = await tool().execute("outer", { shell: "bash", command: "prnitf ok", check });
    const ran = mode === "success" || mode === "reject again";
    assert.equal(readFileSync(join(cwd, "log"), "utf8"), (ran ? next : "prnitf ok") + "\n");
    if (mode === "success") assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
    else assert.equal(result.structuredContent, undefined);
    const trace = await history("outer", 4096);
    if (ran) assert.match(trace, /Authorized replacement[\s\S]*Authorized checker[\s\S]*Authorized undo[\s\S]*Undo exit 0[\s\S]*Checker exit/);
    else assert.doesNotMatch(trace, /Authorized undo/);
    if (mode === "reject again") assert.match(JSON.stringify(requests[1][1].messages.at(-1)), /External check.*prntf ok/);
  });
}

test("checker override receives exact stdin; bypass and infrastructure failure never open review", async (t) => {
  const { tool, requests, cwd } = await scripted(t, []);
  const command = "printf '中文' > ran\n\n";
  const good = await tool().execute("ok", { command, check: ["bash", "-c", "cat > source"] });
  assert.partialDeepStrictEqual(good.structuredContent, { exit_code: 0 });
  assert.equal(readFileSync(join(cwd, "source"), "utf8"), command);
  for (const checker of [["not-a-real-checker-1234"], ["sleep", "4"]]) {
    const failed = await tool().execute("failed", { command: "touch marker", check: checker, timeout: 0.1 });
    assert.equal(failed.isError, true);
    assert.equal(failed.structuredContent, undefined);
    assert.ok(!existsSync(join(cwd, "marker")));
  }
  const bypass = await tool().execute("skip", { command: "false", check: ["touch", "marker"], skipCheck: true });
  assert.partialDeepStrictEqual(bypass.structuredContent, { exit_code: 1 });
  assert.ok(!existsSync(join(cwd, "marker")));
  assert.equal(requests.length, 0);
});
