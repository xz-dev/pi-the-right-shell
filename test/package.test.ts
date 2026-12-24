import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("package pins pi-extension-utils and does not depend on a subagent runtime", async () => {
  const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
  };
  const direct = {
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.peerDependencies,
  };
  assert.match(direct["pi-extension-utils"] ?? "", /e1191eb8d85255ecfed877720cc1436e7cb94f49/);
  for (const name of Object.keys(direct)) {
    assert.equal(name.includes("subagent"), false, name);
    assert.equal(name.includes("pi-subagents"), false, name);
  }
  const { capThinkingLevel } = await import("pi-extension-utils/thinking-cap");
  assert.equal(capThinkingLevel("xhigh"), "medium");
  const feedback = await import("pi-extension-utils/private-inquiry-feedback");
  assert.equal(typeof feedback.runMemoryPrivateInquiry, "function");
});
