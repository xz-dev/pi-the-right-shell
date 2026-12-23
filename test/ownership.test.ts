import assert from "node:assert/strict";
import test from "node:test";
import { ownershipOptOutFromEnv, planShellInstallation } from "../src/ownership.ts";

test("ownership opt-out is the host's explicit PI_NO_PROCESS_OWNERSHIP=1", () => {
  assert.equal(ownershipOptOutFromEnv({}), false);
  assert.equal(ownershipOptOutFromEnv({ PI_NO_PROCESS_OWNERSHIP: "0" }), false);
  assert.equal(ownershipOptOutFromEnv({ PI_NO_PROCESS_OWNERSHIP: "1" }), true);
});

test("default ownership wraps active tools on both supported hosts", () => {
  for (const version of ["1.10.0", "1.10.0-xz.520.1.ga499f530"]) {
    const plan = planShellInstallation({ version, activeTools: ["read", "bash", "powershell", "process_list"] });
    assert.deepEqual(plan.wrap, ["bash", "powershell"]);
    assert.equal(plan.limitation, undefined);
  }
});

test("older downstream builds keep process cleanup on the built-ins", () => {
  const plan = planShellInstallation({ version: "1.10.0-xz.499.1.g94df55f7", activeTools: ["bash", "powershell"] });
  assert.deepEqual(plan.wrap, []);
  assert.match(plan.limitation ?? "", /process cleanup/);
});

test("opt-out wraps only shells the host already activated", () => {
  assert.deepEqual(
    planShellInstallation({ ownershipOptOut: true, activeTools: ["read", "bash", "edit", "write"] }).wrap,
    ["bash"],
  );
  assert.deepEqual(
    planShellInstallation({ ownershipOptOut: true, activeTools: ["bash", "powershell"] }).wrap,
    ["bash", "powershell"],
  );
  assert.deepEqual(planShellInstallation({ ownershipOptOut: true, activeTools: ["read", "edit"] }).wrap, []);
});
