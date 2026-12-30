import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("package pins HTTPS archives and prepares the private review runtime", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const utils = manifest.dependencies["pi-extension-utils"];
  assert.match(utils, /^https:\/\/github\.com\/xz-dev\/pi-extension-utils\/archive\/[a-f0-9]{40}\.tar\.gz$/);
  assert.match(manifest.dependencies["private-inquiry-subagents-runtime"],
    /^https:\/\/github\.com\/nicobailon\/pi-subagents\/archive\/[a-f0-9]{40}\.tar\.gz$/);
  assert.deepEqual(manifest.allowScripts, { [utils]: true });
  assert.deepEqual(manifest.trustedDependencies, ["pi-extension-utils"]);
  const { createWatchdogRuntime } = await import("private-inquiry-subagents-runtime/watchdog-runtime");
  assert.equal(typeof createWatchdogRuntime, "function");
  const { capThinkingLevel } = await import("pi-extension-utils/thinking-cap");
  assert.equal(capThinkingLevel("xhigh"), "medium");
  const feedback = await import("pi-extension-utils/private-inquiry-feedback");
  assert.equal(typeof feedback.runMemoryPrivateInquiry, "function");
});
