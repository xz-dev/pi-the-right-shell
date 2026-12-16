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
  assert.match(direct["pi-extension-utils"] ?? "", /0aae12b67e2fbace830a1ce17cb232b66367b080/);
  for (const name of Object.keys(direct)) {
    assert.equal(name.includes("subagent"), false, name);
    assert.equal(name.includes("pi-subagents"), false, name);
  }
  const feedback = await import("pi-extension-utils/private-inquiry-feedback");
  assert.equal(typeof feedback.runMemoryPrivateInquiry, "function");
});
