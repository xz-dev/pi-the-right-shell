import assert from "node:assert/strict";
import test from "node:test";
import { row } from "./row.ts";
import { accept, repair, scripted, submission } from "./scripted.ts";

test("two proposals and one actual retry show distinct live stages and final times", async t => {
  const { tool, session } = await scripted(t, [repair("printf '"), repair("printf ok")]);
  const { frames, render } = row(session.getToolDefinition("shell")!);
  const result = await tool().execute("outer", { command: "prnitf ok", timeout: 25 }, undefined, render);
  render(result, false);
  assert.match(frames.join("\n"), /Running.*25s.*Reviewing.*Fix 1\/3 · Checking syntax.*Fix 2\/3 · Waiting for approval.*Retry 1 · Running/s);
  assert.match(frames.at(-1)!, /Exit 0 · 2 fixes · 1 retry · last run [\d.]+s · total 60s$/);
  assert.doesNotMatch(frames.join("\n"), /Elapsed |Took /);
});

test("review preserves output without counting a fix or retry", async t => {
  const review = Promise.withResolvers<ReturnType<typeof submission>>();
  const { tool, session, requests } = await scripted(t, [review.promise]);
  const { frames, render } = row(session.getToolDefinition("bash")!);
  const pending = tool("bash").execute("outer", { command: "echo failure; exit 1" }, undefined, render);
  try {
    await t.waitFor(() => assert.equal(requests.length, 1));
    assert.match(frames.at(-1)!, /failure.*Exit 1 · Reviewing.*last run/s);
  } finally {
    review.resolve(submission(accept));
    render(await pending, false);
  }
  assert.match(frames.at(-1)!, /Exit 1 · Reviewed · 0 fixes · 0 retries · last run [\d.]+s · total 60s$/);
});

test("a silent successful command shows the checker separately from the first run", async t => {
  const { tool, session } = await scripted(t, []);
  const { frames, render } = row(session.getToolDefinition("shell")!);
  const result = await tool().execute("outer", { command: "true", check: ["bash", "-n"] }, undefined, render);
  render(result, false);
  assert.match(frames.join("\n"), /Checker · Waiting for approval.*Running checker.*Running · .*Exit 0 · 0 fixes · 0 retries/s);
});

test("a syntax repair before the first run is not a retry", async t => {
  const { tool, session } = await scripted(t, [repair("printf ok")]);
  const { frames, render } = row(session.getToolDefinition("shell")!);
  const result = await tool().execute("outer", { command: "printf '" }, undefined, render);
  render(result, false);
  assert.match(frames.at(-1)!, /Exit 0 · 1 fix · 0 retries/);
});

test("native timeout still throws and the final error keeps the last run time", async t => {
  const { tool, session } = await scripted(t, []);
  const { frames, render } = row(session.getToolDefinition("bash")!);
  await assert.rejects(tool("bash").execute("outer", { command: "sleep 5", timeout: 0.15 }, undefined, render), /timed out/);
  const error = { content: [], details: undefined, isError: true };
  render(error, false);
  assert.match(frames.at(-1)!, /0 fixes · 0 retries · last run [\d.]+s · total 60s/);
  render(error, false);
  assert.equal(frames.at(-1), frames.at(-2));
});

test("undo does not count as a retry", async t => {
  const { tool, session } = await scripted(t, [{ ...repair("mkdir out && printf ok"), effects: "reversible", undo: { command: "rmdir out" } }]);
  const { frames, render } = row(session.getToolDefinition("shell")!);
  const result = await tool().execute("outer", { command: "mkdir out && prnitf ok" }, undefined, render);
  render(result, false);
  assert.match(frames.join("\n"), /Undo 1\/1 · Waiting for approval.*Undo 1\/1 · \d.*Retry 1 · Running.*1 fix · 1 retry/s);
});
