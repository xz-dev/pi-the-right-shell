import assert from "node:assert/strict";
import fs, { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { Type } from "typebox";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { workspace } from "./host.ts";
import { accept, repair, scripted } from "./scripted.ts";

const bad = "mkdir out && prnitf ok";
const good = "mkdir out && printf ok";
async function isolated(t: TestContext, hooks?: ExtensionFactory) {
  const cwd = workspace(t);
  const f = await scripted(t, [repair(good, true)], { hooks, options: { cwd }, lease: { cwd, exclusive: () => true } });
  return { ...f, out: join(cwd, "out") };
}

test("authorized repair restores only an attributable empty directory, then delegates once", async (t) => {
  const { run, history, requests, events, out } = await isolated(t);
  const result = await run(bad);
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
  assert.deepEqual(events, ["outer:bash:outer/1"]);
  assert.equal(requests.length, 1);
  assert.ok(lstatSync(out).isDirectory());
  const trace = await history("outer");
  assert.match(trace, /Authorized[\s\S]+Undo:[\s\S]+Verified restoration[\s\S]+Executed \(exit 0\)/);
  assert.equal(trace.match(/Executed \(/g)?.length, 2);
});

for (const change of ["deny", "mutate", "bypass", "preexisting", "replaced", "symlink", "nonempty", "other writer"] as const) {
  test(`no undo or replay after ${change}`, async (t) => {
    const { run, history, out } = await isolated(t, (pi) => {
      pi.on("tool_call", (event, ctx) => {
        if (!event.parentToolCallId) return;
        if (change === "deny") return { block: true, reason: "Not permitted" };
        if (change === "mutate") Object.assign(event.input, { command: "touch unexpected" });
        if (change === "bypass") Object.assign(event.input, { skipCheck: true });
        if (change === "nonempty") writeFileSync(join(out, "file"), "keep");
        if (change === "other writer") writeFileSync(join(ctx.cwd, "other"), "keep");
        if (change === "replaced" || change === "symlink") {
          renameSync(out, `${out}-old`);
          if (change === "replaced") mkdirSync(out);
          else symlinkSync(`${out}-old`, out);
        }
      });
    });
    if (change === "preexisting") mkdirSync(out);
    const result = await run(bad);
    assert.equal(result.isError, true);
    assert.equal(result.content.length, 1);
    assert.ok(existsSync(out));
    assert.ok(!existsSync(join(out, "..", "unexpected")));
    const text = await history("outer");
    assert.doesNotMatch(text, /Undo:/);
    assert.equal(text.match(/Executed \(/g)?.length, 1);
  });
}

for (const mode of ["remove", "verify", "cancelBefore", "cancelAfter"]) {
  test(`restoration stops on ${mode} with no further execution`, async (t) => {
    const ac = new AbortController();
    const { run, out, events } = await isolated(t, (pi) => {
      if (mode === "cancelBefore") pi.on("tool_call", () => { ac.abort(); });
    });
    const mock = t.mock.method(fs, "rmdirSync", (path: string) => {
      if (mode === "remove") throw new Error("refused");
      if (mode !== "verify") rmdirSync(path);
      if (mode === "cancelAfter") ac.abort();
    });
    const result = await run(bad, "outer", ac.signal);
    mock.mock.restore();
    assert.equal(mock.mock.callCount(), mode === "cancelBefore" ? 0 : 1);
    assert.equal(existsSync(out), mode !== "cancelAfter");
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 127 });
    if (!ac.signal.aborted) assert.match(JSON.stringify(result.content), /Restoration unconfirmed/);
    assert.equal(events.length, 1);
  });
}

test("a timed-out nested repair is terminal even after it modified a file", async (t) => {
  const command = "echo once >> log; sleep '4'";
  const { tool, requests, history, cwd, events } = await scripted(t, [repair(command), repair(command)]);
  const result = await tool().execute("outer", { command: "echo once >> log; sleep '4", timeout: 0.15 });
  assert.equal(result.isError, true);
  assert.match(JSON.stringify(result.content), /timed out/);
  assert.doesNotMatch(JSON.stringify(result.content), /Nothing ran/);
  assert.equal(result.structuredContent, undefined);
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "once\n");
  assert.equal(events.length, 1);
  assert.equal(requests.length, 1);
  assert.match(await history("outer"), /termination unconfirmed/);
});

test("unknown pipeline, shared append, output publication and mixed effects are never repeated", async (t) => {
  const commands = ["printf x >> log ; prnitf ok", "printf x | prnitf ok", "mkdir dir && echo x > published && prnitf ok", bad];
  const { run, cwd, history } = await scripted(t, commands.map((cmd) => repair(cmd.replace("prnitf", "printf"))));
  for (const [i, cmd] of commands.entries()) {
    const id = `unsafe-${i}`;
    assert.partialDeepStrictEqual((await run(cmd, id)).structuredContent, { exit_code: 127 });
    const text = await history(id);
    assert.match(text, /replay refused/);
    assert.doesNotMatch(text, /Undo:/);
  }
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "x");
  assert.ok(existsSync(join(cwd, "dir")));
});

test("a configured prefix counts as part of the attempt; skipCheck cannot authorize replay", async (t) => {
  const { run, cwd, history } = await scripted(t, [repair("printf ok", true)], { settings: { shellCommandPrefix: "printf x >> log" } });
  assert.partialDeepStrictEqual((await run("prnitf ok")).structuredContent, { exit_code: 127 });
  assert.equal(readFileSync(join(cwd, "log"), "utf8"), "x");
  assert.match(await history("outer"), /replay refused/);
});

test("an unrelated nested bash goes through its own preflight and private review", async (t) => {
  const { tool, events, requests, history } = await scripted(t, [repair("printf ok")], { hooks(pi) {
    pi.registerTool({ name: "delegate", label: "delegate", description: "Nested test", parameters: Type.Object({}),
      async execute(_id, _args, _signal, _update, ctx) {
        return (await ctx.executeTool("bash", { command: "printf 'ok" })).result;
      } });
  } });
  const result = await tool("delegate").execute("other", {});
  assert.partialDeepStrictEqual(result.structuredContent, { output: "ok" });
  assert.equal(requests.length, 1);
  assert.deepEqual(events, ["other:bash:other/1", "other/1:bash:other/1/1"]);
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

test("interleaved calls with identical text have independent decisions, histories and dispatch IDs", async (t) => {
  const { run, events, history, requests, session } = await scripted(t, [repair("printf ok"), repair("printf ok"), accept]);
  const results = await Promise.all([run("prnitf ok", "one"), run("prnitf ok", "two")]);
  for (const r of results) assert.partialDeepStrictEqual(r.structuredContent, { exit_code: 0 });
  assert.deepEqual(events.sort(), ["one:bash:one/1", "two:bash:two/1"]);
  assert.notEqual(requests[0][2]?.sessionId, requests[1][2]?.sessionId);
  assert.doesNotMatch(await history("one"), /call two/);
  assert.doesNotMatch(await history("two"), /call one/);
  const unrelated = await run("false", "one/2");
  assert.equal(unrelated.isError, true);
  const entries = session.sessionManager.getBranch().filter((e) => e.type === "custom");
  assert.equal(entries.length, 3);
  assert.doesNotMatch(JSON.stringify(entries), /submit_shell_review|command not found|Privately review/);
});
