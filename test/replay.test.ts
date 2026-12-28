import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Type } from "typebox";
import { accept, repair, scripted } from "./scripted.ts";

const bad = "mkdir out && prnitf ok";
const good = "mkdir out && printf ok";
const reversible = (command: string, inverse: string) => ({ ...repair(command), effects: "reversible", undo: { command: inverse } });
const fix = reversible(good, "rmdir out");

test("authorized recovery without a lease runs once and stays under the original call", async (t) => {
  const { run, history, requests, events, cwd } = await scripted(t, [fix]);
  const result = await run(bad);
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
  assert.deepEqual(events, ["outer:shell:outer/1", "outer/1:shell:outer/1/1"]);
  assert.equal(requests.length, 1);
  assert.ok(existsSync(join(cwd, "out")));
  const trace = await history("outer");
  assert.match(trace, /Authorized replacement[\s\S]+Authorized undo[\s\S]+Undo exit 0[\s\S]+Executed \(exit 0\)/);
  assert.equal(trace.match(/Executed \(/g)?.length, 2);
  assert.equal((await history()).match(/toolCallId=/g)?.length, 1);
});

const nested = "mkdir out && mkdir out/child && prnitf ok";
const ordered = { ...repair(nested.replace("prnitf", "printf")), effects: "reversible",
  undo: [{ shell: "python3", command: "import os; os.rmdir('out/child')" }, { shell: "bash", command: "rmdir out" }] };

test("the agent can undo two effects in order and retry once", async t => {
  const { run, history, cwd, requests, events } = await scripted(t, [ordered]);
  const result = await run(nested);
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
  assert.ok(existsSync(join(cwd, "out/child")));
  assert.equal(requests.length, 1);
  assert.equal(events.length, 3);
  const trace = await history("outer");
  assert.match(trace, /corrections: 1/);
  assert.match(trace, /Authorized undo.*python3[\s\S]*Undo exit 0[\s\S]*Authorized undo.*rmdir out[\s\S]*Undo exit 0[\s\S]*Executed \(exit 0\)/);
});

for (const denied of [false, true]) {
  test(`a ${denied ? "denied" : "failed"} second undo stops remaining steps and preserves the target error`, async t => {
    const undo = [{ command: "rmdir out/child" }, { command: "rmdir missing" }, { command: "rmdir out" }];
    const { run, history, cwd, requests, events } = await scripted(t, [{ ...ordered, undo }], { hooks(pi) {
      pi.on("tool_call", event => {
        if (denied && event.toolName === "shell" && event.input.command === "rmdir missing") {
          return { block: true, reason: "denied" };
        }
      });
    } });
    const result = await run(nested);
    assert.equal(result.isError, true);
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 127 });
    assert.match(JSON.stringify(result.content), /Restoration unconfirmed/);
    assert.ok(existsSync(join(cwd, "out")) && !existsSync(join(cwd, "out/child")));
    assert.equal(requests.length, 1);
    assert.equal(events.length, 3);
    assert.equal((await history("outer")).match(/Executed \(/g)?.length, 1);
  });
}

test("an invalid later undo invalidates the whole plan before any command runs", async t => {
  const undo = [{ command: "rmdir out/child" }, { command: "rmdir out\0" }];
  const { run, cwd, events } = await scripted(t, [{ ...ordered, undo }]);
  assert.partialDeepStrictEqual((await run(nested)).structuredContent, { exit_code: 127 });
  assert.deepEqual(events, []);
  assert.ok(existsSync(join(cwd, "out/child")));
});

for (const change of ["deny", "mutate", "skip", "selector", "deny undo", "cancel before", "cancel after", "nonempty"]) {
  test(`recovery stops on ${change}`, async (t) => {
    const abort = new AbortController();
    const { run, cwd, requests } = await scripted(t, [fix], { hooks(pi) {
      pi.on("tool_call", (event, ctx) => {
        if (!event.parentToolCallId || event.toolName !== "shell") return;
        if (event.input.command === "rmdir out") {
          if (change === "deny undo") return { block: true, reason: "not permitted" };
          if (change === "cancel before") abort.abort();
          if (change === "nonempty") writeFileSync(join(ctx.cwd, "out/file"), "keep");
          return;
        }
        if (change === "deny") return { block: true, reason: "not permitted" };
        if (change === "mutate") Object.assign(event.input, { command: "touch unexpected" });
        if (change === "skip") Object.assign(event.input, { skipCheck: true });
        if (change === "selector") Object.assign(event.input, { shell: ["bash"] });
      });
      pi.on("tool_execution_end", (event) => {
        if (change === "cancel after" && event.toolCallId === "outer/1/1") abort.abort();
      });
    } });
    const result = await run(bad, "outer", abort.signal);
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 127 });
    assert.equal(requests.length, 1);
    assert.equal(existsSync(join(cwd, "out")), change !== "cancel after");
    assert.ok(!existsSync(join(cwd, "unexpected")));
    if (change === "nonempty") assert.match(JSON.stringify(result.content), /Restoration unconfirmed/);
  });
}

test("timeout in a nested repair is terminal even after a write", async (t) => {
  const command = "echo once >> log; sleep '4'";
  const { tool, requests, history, cwd, events } = await scripted(t, [repair(command), repair(command)]);
  const result = await tool().execute("outer", { command: "echo once >> log; sleep '4", timeout: 0.15 });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /timed out/);
  assert.equal(result.structuredContent, undefined);
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "once\n");
  assert.equal(events.length, 1);
  assert.equal(requests.length, 1);
  assert.match(await history("outer"), /termination unconfirmed/);
});

test("unknown effects, missing inverse and skipCheck do not authorize a repeat", async (t) => {
  const { run, cwd, events, requests } = await scripted(t, ["unknown", "reversible"].map((effects) =>
    ({ ...repair("printf ok", true), effects })), { settings: { shellCommandPrefix: "printf x >> log" } });
  for (const id of ["unknown", "incomplete"]) assert.partialDeepStrictEqual((await run("prnitf ok", id)).structuredContent, { exit_code: 127 });
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "xx");
  assert.equal(requests.length, 2);
  assert.deepEqual(events, []);
});

test("outstanding effects survive a syntax rejection", async (t) => {
  const { run, requests, history } = await scripted(t, [reversible("mkdir out && printf 'ok", "rmdir out"), fix]);
  assert.partialDeepStrictEqual((await run(bad)).structuredContent, { exit_code: 0 });
  assert.match(JSON.stringify(requests[1][1].messages.at(-1)), /Target bash/);
  assert.equal((await history("outer")).match(/Undo exit 0/g)?.length, 1);
});

test("unrelated nested shell opens its own review", async (t) => {
  const { tool, events, requests, history } = await scripted(t, [repair("printf ok")], { hooks(pi) {
    pi.registerTool({ name: "delegate", label: "delegate", description: "Nested test", parameters: Type.Object({}),
      async execute(_id, _args, _signal, _update, ctx) {
        return (await ctx.executeTool("shell", { command: "printf 'ok" })).result;
      } });
  } });
  const result = await tool("delegate").execute("other", {});
  assert.partialDeepStrictEqual(result.structuredContent, { output: "ok" });
  assert.equal(requests.length, 1);
  assert.deepEqual(events, ["other:shell:other/1", "other/1:shell:other/1/1"]);
  assert.match(await history("other/1"), /corrections: 1/);
});

test("a history write failure never repeats a repaired command", async (t) => {
  const { run, cwd, session, requests } = await scripted(t, [repair("echo ok >> 'file'")]);
  t.mock.method(session.sessionManager, "appendCustomEntry", () => { throw new Error("read only"); });
  const result = await run("echo ok >> 'file");
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0 });
  assert.equal(readFileSync(join(cwd, "file"), "utf8"), "ok\n");
  assert.equal(requests.length, 1);
});

test("identical concurrent calls keep independent decisions, histories and dispatch IDs", async (t) => {
  const { run, events, history, requests, session } = await scripted(t, [repair("printf ok"), repair("printf ok"), accept]);
  const results = await Promise.all([run("prnitf ok", "one"), run("prnitf ok", "two")]);
  for (const r of results) assert.partialDeepStrictEqual(r.structuredContent, { exit_code: 0 });
  assert.deepEqual(events.sort(), ["one:shell:one/1", "two:shell:two/1"]);
  assert.notEqual(requests[0][2]?.sessionId, requests[1][2]?.sessionId);
  assert.doesNotMatch(await history("one"), /call two/);
  assert.doesNotMatch(await history("two"), /call one/);
  assert.equal((await run("false", "one/2")).isError, true);
  const entries = session.sessionManager.getBranch().filter((e) => e.type === "custom");
  assert.equal(entries.length, 3);
  assert.doesNotMatch(JSON.stringify(entries), /submit_shell_review|command not found|Privately review/);
});
