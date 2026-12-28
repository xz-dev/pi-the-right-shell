import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { getModel } from "@earendil-works/pi-ai/compat";
import { accept, repair, scripted } from "./scripted.ts";

test("the main agent decides unchecked runtime failures without reviewing success or bypass", async (t) => {
  const { tool, requests, history } = await scripted(t, [accept]);
  for (const [id, command, skipCheck] of [["ok", "true", false], ["bypass", "false", true], ["failed", "false", false]] as const) {
    const result = await tool().execute(id, { command, shell: ["bash"], skipCheck });
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: command === "true" ? 0 : 1 });
  }
  assert.equal(requests.length, 1);
  assert.match(await history("failed"), /No checker selected[\s\S]*ACCEPT: Genuine failure/);
});

test("the agent sees the effective default prefix but explicit argv does not inherit it", async (t) => {
  const { run, tool, requests, cwd } = await scripted(t, [{ ...repair("printf ok"), effects: "unknown" }, accept],
    { settings: { shellPath: "/bin/bash", shellCommandPrefix: "printf x >> log" } });
  assert.partialDeepStrictEqual((await run("prnitf ok")).structuredContent, { exit_code: 127 });
  await tool().execute("explicit", { shell: ["bash"], command: "false" });
  const first = JSON.stringify(requests[0][1].messages.at(-1));
  assert.match(first, /printf x >> log/);
  assert.match(first, /\/bin\/bash/);
  assert.doesNotMatch(JSON.stringify(requests[1][1].messages.at(-1)), /printf x >> log/);
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "x");
});

test("the active agent repairs Python from the exit code and diagnostic", async (t) => {
  const { tool, requests, history } = await scripted(t, [repair("print(42)")]);
  const result = await tool().execute("outer", { shell: "python3", command: "pritn(42)" });
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "42\n" });
  assert.equal(requests.length, 1);
  const evidence = requests[0][1].messages.at(-1)!.content;
  assert.match(String(evidence), /"exitCode":1/);
  assert.match(String(evidence), /NameError/);
  const trace = await history("outer");
  assert.match(trace, /Interpreter argv: \["python3","-"\]/);
  assert.match(trace, /Executed \(exit 1\): pritn\(42\)[\s\S]+Proposal 1: print\(42\)[\s\S]+Effects: none[\s\S]+Executed \(exit 0\): print\(42\)/);
});

for (const [parent, expected, compatible, medium] of [
  ["xhigh", "medium", true, true], ["high", "low", true, false],
  ["low", "low", true, true], ["off", undefined, true, true], ["xhigh", "xhigh", false, true],
] as const) {
  test(`private effort ${parent} -> ${expected ?? "off"} across corrections`, async t => {
    const model = { ...getModel("anthropic", "claude-haiku-4-5")!, id: "test-effort", reasoning: true,
      thinkingLevelMap: { xhigh: "xhigh", ...(medium ? {} : { medium: null }) },
      compat: { supportsMidConvoEffort: compatible } };
    const { session, requests, run } = await scripted(t, [repair("prnitf ok"), repair("printf ok")],
      { options: { model, thinkingLevel: parent } });
    assert.equal(session.thinkingLevel, parent);
    assert.partialDeepStrictEqual((await run("prnitf 'ok")).structuredContent, { output: "ok", exit_code: 0 });
    assert.equal(requests.length, 2);
    for (const [selected, , options] of requests) {
      assert.equal(selected.id, model.id);
      assert.equal(options?.reasoning, expected);
    }
    assert.equal(session.thinkingLevel, parent);
  });
}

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
