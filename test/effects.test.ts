import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { classifyAttempt, confirmCreatedDirectory, observeNewDirectory, undoEmptyDirectory } from "../src/effects.ts";

test("classification keeps unknown effects unknown", () => {
  assert.equal(classifyAttempt("gti status").kind, "none");
  assert.equal(classifyAttempt("echo hi").kind, "none");
  assert.equal(classifyAttempt("mkdir temporary-output && gti status").kind, "empty-directory");
  assert.equal(classifyAttempt("printf more >> log && false").kind, "unknown");
  assert.equal(classifyAttempt("echo hi", "printf x >> log").kind, "unknown");
  assert.equal(classifyAttempt("mkdir /tmp/out && true").kind, "unknown");
  assert.equal(classifyAttempt("mkdir ../out && true").kind, "unknown");
});

test("undo reports a failed removal and a failed verification without a second plan", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "right-shell-effects-"));
  try {
    const proof = await observeNewDirectory(cwd, "temporary-output");
    assert.ok(proof);
    await mkdir(proof.absolute);
    assert.equal(await confirmCreatedDirectory(proof), true);
    const failedUndo = await undoEmptyDirectory(proof, async () => {
      throw new Error("injected undo failure");
    });
    assert.equal(failedUndo.ok, false);
    assert.match(failedUndo.warning ?? "", /injected undo failure/);
    const failedVerify = await undoEmptyDirectory(proof, async () => {
      await writeFile(join(proof.absolute, "raced"), "x");
    });
    assert.equal(failedVerify.ok, false);
    assert.match(failedVerify.warning ?? "", /still present|changed|not attempted/);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
