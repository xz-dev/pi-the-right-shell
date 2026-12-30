import assert from "node:assert/strict";
import { unlinkSync } from "node:fs";
import test, { type TestContext } from "node:test";
import type { ClassifierContext } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import { row } from "./row.ts";
import { accept, repair, scripted } from "./scripted.ts";

function jev(t: TestContext, judge: (request: ClassifierContext, options: { signal: AbortSignal }) => unknown) {
  const key = Symbol.for("pi-llm-as-jev:service");
  const registry = globalThis as Record<symbol, unknown>;
  const previous = registry[key];
  registry[key] = { version: 2, judge };
  t.after(() => { if (previous === undefined) delete registry[key]; else registry[key] = previous; });
}

function verdict(choice: string) {
  const probabilities = { ACCEPT: 0, REWRITE: 0, UNSURE: 0, [choice]: 1 };
  return { stopReason: "stop", backend: "classifier", model: "test/jev", dropped: [],
    answers: { verdict: { type: "choice", choice, probabilities, confidence: 1 } } };
}

test("Jev can preserve an expected nonzero exit without reading conversation history or opening main review", async t => {
  const { run, session, requests, events, history } = await scripted(t, [accept]);
  const inputs: ClassifierContext[] = [];
  jev(t, request => { inputs.push(request); return verdict("ACCEPT"); });
  let reads = 0;
  session.sessionManager.appendMessage({ role: "user", timestamp: 1,
    content: [{ type: "text", get text() { reads++; return "private task"; } }] });
  const command = "grep -F needle /dev/null";
  const result = await run(command);
  assert.equal(requests.length, 0);
  assert.equal(reads, 0);
  assert.deepEqual(events, []);
  assert.equal(result.isError, true);
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 1, output: "" });
  assert.equal(result.content.length, 1);
  assert.equal(inputs.length, 1);
  assert.deepEqual(inputs[0].state, { shell: "bash", command, exitCode: 1, output: "" });
  assert.doesNotMatch(JSON.stringify(inputs), /private task/);
  assert.match(await history("outer"), /Jev: ACCEPT/);
});

test("Jev gets the output tail without Pi's local file path or display notices", async t => {
  const { run } = await scripted(t, []);
  let output: unknown;
  jev(t, ({ state }) => { output = state.output; return verdict("ACCEPT"); });
  const result = await run("seq 3000; exit 1");
  const path = (result.details as { fullOutputPath: string }).fullOutputPath;
  t.after(() => unlinkSync(path));
  assert.equal(result.content[0].type, "text");
  assert.ok(result.content[0].text.includes(path));
  const raw = (result.structuredContent as { output: string }).output;
  assert.equal(output, raw.slice(-4096));
});

test("only the original target exit goes to Jev, not checks, success, bypass or corrected commands", async t => {
  const { tool, requests, run } = await scripted(t, [accept, repair("false"), accept]);
  const seen: unknown[] = [];
  jev(t, ({ state }) => { seen.push(state.command); return verdict("ACCEPT"); });
  await run("true", "ok");
  await tool().execute("skip", { command: "false", skipCheck: true });
  await tool().execute("check", { command: "true", check: ["false"] });
  await run("false '");
  assert.equal(requests.length, 3);
  await tool("bash").execute("native", { command: "exit 7" });
  assert.deepEqual(seen, ["exit 7"]);
});

test("a clear command error narrows only the first request, keeping native authorization and one review session", async t => {
  const first = { reason: "Typo", command: "prntf ok", effects: "none" };
  const { tool, requests, events } = await scripted(t, [first, repair("printf ok")]);
  let calls = 0;
  jev(t, () => { calls++; return verdict("REWRITE"); });
  const result = await tool("bash").execute("outer", { command: "prnitf ok" });
  assert.equal(calls, 1);
  const narrowed = requests[0][1].tools![0];
  assert.ok(Value.Check(narrowed.parameters, first));
  assert.ok(!Value.Check(narrowed.parameters, accept));
  assert.doesNotMatch(JSON.stringify([narrowed, requests[0][1].messages.at(-1)]), /ACCEPT|REPAIR/);
  const full = requests[1][1].tools![0];
  assert.ok(Value.Check(full.parameters, accept));
  assert.ok(Value.Check(full.parameters, repair("printf ok")));
  assert.equal(requests[0][2]?.sessionId, requests[1][2]?.sessionId);
  assert.deepEqual(events, ["outer:bash:outer/1", "outer:bash:outer/2"]);
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
});

test("the main agent can decline a Jev rewrite, but cannot retry without an effect assessment", async t => {
  const { run, requests, history, events } = await scripted(t, [
    { reason: "The user requested a failing example" },
    { reason: "Typo", command: "printf ok" },
    { reason: "Typo", command: "printf ok", effects: "reversible" },
  ]);
  jev(t, () => verdict("REWRITE"));
  for (const id of ["decline", "missing-effects", "missing-undo"]) {
    assert.partialDeepStrictEqual((await run("prnitf ok", id)).structuredContent, { exit_code: 127 });
    assert.match(await history(id), id === "decline" ? /Agent ACCEPT: The user requested/ : /review invalid/);
  }
  assert.equal(requests.length, 3);
  assert.deepEqual(events, []);
});

test("uncertain, dropped, failed and invalid verdicts leave the full decision to the main agent", async t => {
  const uncertain = verdict("REWRITE");
  uncertain.answers.verdict.confidence = 0.4;
  const cases = [verdict("UNSURE"), uncertain, { ...verdict("REWRITE"), dropped: ["verdict"] },
    { ...verdict("ACCEPT"), stopReason: "error" }, { ...verdict("ACCEPT"), answers: {} },
    { ...verdict("REWRITE"), stopReason: "aborted" }, new Error("unavailable")];
  const { run, requests } = await scripted(t, cases.map(() => repair("printf ok")));
  let calls = 0;
  jev(t, () => {
    const result = cases[calls++];
    if (result instanceof Error) throw result;
    return result;
  });
  for (const i of cases.keys()) {
    const result = await run("prnitf ok", `fallback-${i}`);
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
    const schema = requests[i][1].tools![0].parameters;
    assert.ok(Value.Check(schema, accept));
    assert.ok(Value.Check(schema, repair("printf ok")));
  }
  assert.equal(calls, cases.length);
});

test("private or oversized evidence stays with the original reviewer", async t => {
  const { run, requests } = await scripted(t, [accept, accept]);
  let calls = 0;
  jev(t, () => { calls++; return verdict("ACCEPT"); });
  await run("echo password=secret; false", "sensitive");
  await run(`false #${"x".repeat(5000)}`, "oversized");
  assert.equal(calls, 0);
  assert.equal(requests.length, 2);
});

test("the live row shows only the reviewer in use and follows a Jev handoff", async t => {
  const { tool, session } = await scripted(t, [accept, accept]);
  const { render, frames } = row(session.getToolDefinition("shell")!);
  let choice = "ACCEPT";
  for (const [name, expected] of [
    ["absent", ["Reviewing"]],
    ["accepted", ["Reviewing(jev)"]],
    ["fallback", ["Reviewing(jev)", "Reviewing"]],
  ] as const) {
    if (name === "accepted") jev(t, () => verdict(choice));
    if (name === "fallback") choice = "UNSURE";
    frames.length = 0;
    render(await tool().execute(name, { command: "echo failure; exit 1" }, undefined, render), false);
    const stages = frames.flatMap(frame => frame.match(/Reviewing(?:\(jev\))?/g) ?? []);
    assert.deepEqual(stages, expected);
    assert.match(frames.at(-1)!, /failure.*Exit 1 · Reviewed · 0 fixes · 0 retries/s);
  }
});

test("a hung service cannot block fallback or publish a late verdict", { timeout: 5000 }, async t => {
  const { run, requests, events } = await scripted(t, [repair("printf ok")]);
  const late = Promise.withResolvers<unknown>();
  let active: AbortSignal | undefined;
  jev(t, (_, { signal }) => { active = signal; return late.promise; });
  const result = await run("prnitf ok");
  assert.ok(active?.aborted);
  late.resolve(verdict("ACCEPT"));
  assert.partialDeepStrictEqual(result.structuredContent, { output: "ok", exit_code: 0 });
  assert.equal(requests.length, 1);
  assert.equal(events.length, 1);
});

test("cancellation when the live row switches to the agent prevents a fallback request", async t => {
  const { tool, requests, session } = await scripted(t, [accept]);
  const parent = new AbortController();
  jev(t, () => verdict("UNSURE"));
  const { frames, render } = row(session.getToolDefinition("shell")!);
  const result = await tool().execute("outer", { command: "false" }, parent.signal, update => {
    render(update);
    if (frames.at(-1)?.includes("Reviewing ·")) parent.abort();
  });
  render(result, false);
  assert.ok(parent.signal.aborted);
  assert.equal(requests.length, 0);
});

test("parent cancellation stops Jev without starting fallback or a retry", async t => {
  const { run, requests, events } = await scripted(t, [repair("printf ok")]);
  const started = Promise.withResolvers<AbortSignal>();
  const parent = new AbortController();
  jev(t, (_, { signal }) => { started.resolve(signal); return new Promise(() => {}); });
  const result = run("prnitf ok", "outer", parent.signal);
  const active = await started.promise;
  parent.abort();
  await result;
  assert.ok(active.aborted);
  assert.equal(requests.length, 0);
  assert.deepEqual(events, []);
});
