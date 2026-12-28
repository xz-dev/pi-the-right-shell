import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, writeFileSync } from "node:fs";
import { workspace } from "./host.ts";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { accept, repair, scripted, submission } from "./scripted.ts";

test("checker failure cannot run a command or open a reviewer; only skipCheck bypasses it", async (t) => {
  const shellPath = join(workspace(t), "bash");
  writeFileSync(shellPath, '#!/bin/sh\n[ "$1" = "--version" ] && exit 1\nexec /bin/sh "$@"\n', { mode: 0o755 });
  const { run, requests, tool, cwd } = await scripted(t, [], { settings: { shellPath } });
  const result = await run("touch marker");
  assert.match(JSON.stringify(result.content), /Unsupported Bash dialect/);
  assert.ok(!existsSync(join(cwd, "marker")));
  assert.equal(requests.length, 0);
  const native = await tool("bash").execute("custom", { command: "printf custom" });
  assert.partialDeepStrictEqual(native.structuredContent, { output: "custom", exit_code: 0 });
  const bypass = await tool().execute("bypass", { command: "touch marker", skipCheck: true });
  assert.partialDeepStrictEqual(bypass.structuredContent, { exit_code: 0 });
  assert.ok(existsSync(join(cwd, "marker")));
});

test("native custom wrappers keep runtime review even when named sh", async t => {
  const shellPath = join(workspace(t), "sh");
  writeFileSync(shellPath, '#!/bin/sh\n[ "$1" = "-c" ] || exit 1\nexec /bin/sh "$@"\n', { mode: 0o755 });
  const { tool, requests } = await scripted(t, [accept], { settings: { shellPath } });
  const result = await tool("bash").execute("outer", { command: "exit 7" });
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 7 });
  assert.equal(requests.length, 1);
});

test("last allowed correction runs once and can still fail", async (t) => {
  const { run, requests, events, history } = await scripted(t, [repair("prnitf '"), repair("prnitf --bad"), repair("printf --bad")]);
  const result = await run("prnitf --bad'");
  assert.equal(requests.length, 3);
  assert.equal(events.length, 2);
  assert.equal(result.isError, true);
  assert.partialDeepStrictEqual(result.structuredContent, { exit_code: 2 });
  assert.match(JSON.stringify(result.content), /3 corrections/);
  assert.match(await history("outer"), /outcome: exhausted/);
});

test("failed review setup or invalid response never starts another attempt", async (t) => {
  const { run, events, requests } = await scripted(t, [fauxAssistantMessage("no"), fauxAssistantMessage("try again")]);
  assert.equal((await run("echo '", "bad")).structuredContent, undefined);
  assert.partialDeepStrictEqual((await run("false", "native")).structuredContent, { exit_code: 1 });
  t.mock.method(SessionManager, "inMemory", () => { throw new Error("offline"); });
  const result = await run("echo '", "setup");
  assert.equal(result.isError, true);
  assert.equal(result.structuredContent, undefined);
  assert.equal(requests.length, 2);
  assert.deepEqual(events, []);
});

test("late cancelled and stale reviews do not affect an independent call or follow a sibling branch", async (t) => {
  const { promise, resolve } = Promise.withResolvers<ReturnType<typeof submission>>();
  const { run, session, history, requests, events } = await scripted(t, [promise, accept, promise]);
  const ac = new AbortController();
  const first = run("echo 'bad", "aborted", ac.signal);
  await t.waitFor(() => assert.equal(requests.length, 1));
  ac.abort();
  const second = await run("false", "independent");
  assert.partialDeepStrictEqual(second.structuredContent, { exit_code: 1 });
  const leaf = session.sessionManager.getLeafId()!;
  const third = run("echo 'bad", "stale");
  await t.waitFor(() => assert.equal(requests.length, 3));
  session.sessionManager.resetLeaf();
  resolve(submission(repair("echo bad")));
  await Promise.all([first, third]);
  assert.deepEqual(events, []);
  assert.match(await history(), /empty/);
  session.sessionManager.branch(leaf);
  assert.match(await history(), /independent/);
  assert.doesNotMatch(await history(), /aborted|stale/);
});
