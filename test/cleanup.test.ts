import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { fauxAssistantMessage, registerSessionResourceCleanup } from "@earendil-works/pi-ai";
import { accept, repair, scripted, submission } from "./scripted.ts";

function observe(t: TestContext) {
  const ids: (string | undefined)[] = [];
  t.after(registerSessionResourceCleanup(id => { ids.push(id); }));
  return ids;
}

test("one release per continuation after repair, decline and exhaustion", async t => {
  const { run, requests, session } = await scripted(t, [repair("prnitf ok"), repair("printf ok"), accept,
    repair("echo 'one"), repair("echo 'two"), repair("echo 'three")]);
  const released = observe(t);
  await run("prnitf 'ok", "repair");
  await run("false", "decline");
  await run("echo '", "exhausted");
  const ids = requests.map(r => r[2]?.sessionId);
  assert.deepEqual(ids, [released[0], released[0], released[1], released[2], released[2], released[2]]);
  assert.equal(released.length, 3);
  assert.equal(new Set(released).size, 3);
  assert.ok(released.every(id => id && id !== session.sessionManager.getSessionId()));
});

test("no child to release on success, bypass or Jev acceptance", async t => {
  const { run, tool, requests } = await scripted(t, []);
  const released = observe(t);
  const key = Symbol.for("pi-llm-as-jev:service");
  const services = globalThis as Record<symbol, unknown>;
  services[key] = { version: 2, async judge() {
    return { backend: "llm", model: "test", stopReason: "stop", dropped: [],
      answers: { verdict: { type: "choice", choice: "ACCEPT", confidence: 1, probabilities: { ACCEPT: 1 } } } };
  } };
  t.after(() => { delete services[key]; });
  await run("true", "ok");
  await tool().execute("bypass", { command: "false", skipCheck: true });
  await run("false", "accept");
  assert.equal(requests.length, 0);
  assert.deepEqual(released, []);
});

test("invalid replies and thrown model requests release their own session", async t => {
  const { run, requests } = await scripted(t, [fauxAssistantMessage("invalid")]);
  const released = observe(t);
  for (const id of ["invalid", "throw"]) {
    // The scripted provider throws when there are no replies left.
    const result = await run("false", id);
    assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 1 });
  }
  assert.equal(requests.length, 2);
  assert.deepEqual(released, requests.map(r => r[2]?.sessionId));
});

for (const cause of ["cancel", "timeout", "branch"]) {
  test(`release after ${cause} without touching another concurrent review`, async t => {
    const first = Promise.withResolvers<ReturnType<typeof submission>>();
    const second = Promise.withResolvers<ReturnType<typeof submission>>();
    const { run, session, requests, events } = await scripted(t, [first.promise, second.promise]);
    const released = observe(t);
    const controller = new AbortController();
    const leaf = session.sessionManager.appendMessage({ role: "user", content: "first", timestamp: 1 });
    const a = run("echo 'bad", "first", controller.signal);
    await t.waitFor(() => assert.equal(requests.length, 1));
    if (cause === "branch") {
      session.sessionManager.resetLeaf();
      session.sessionManager.appendMessage({ role: "user", content: "second", timestamp: 2 });
      assert.notEqual(session.sessionManager.getLeafId(), leaf);
    }
    const b = run("false", "second");
    await t.waitFor(() => assert.equal(requests.length, 2));
    if (cause === "cancel") controller.abort();
    if (cause === "timeout") controller.abort(new DOMException("Review timed out", "TimeoutError"));
    first.resolve(submission(repair("echo bad")));
    await a;
    assert.deepEqual(released, [requests[0][2]?.sessionId]);
    second.resolve(submission(accept));
    assert.partialDeepStrictEqual((await b).structuredContent, { exit_code: 1 });
    assert.notEqual(requests[0][2]?.sessionId, requests[1][2]?.sessionId);
    assert.deepEqual(released, requests.map(r => r[2]?.sessionId));
    assert.deepEqual(events, []);
  });
}

test("cleanup failure does not mask success, repeat an operation or suppress history", async t => {
  const { run, requests, events, history } = await scripted(t, [repair("printf ok")]);
  const warn = t.mock.method(console, "warn", () => {});
  t.after(registerSessionResourceCleanup(id => {
    if (id === requests[0]?.[2]?.sessionId) throw new Error("provider cleanup failed");
  }));
  const released = observe(t);
  const result = await run("printf 'ok");
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 0, output: "ok" });
  assert.equal(events.length, 1);
  assert.deepEqual(released, [requests[0][2]?.sessionId]);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(await history("outer"), /outcome: success[\s\S]*Private session resource cleanup failed/);
});
