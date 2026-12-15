import assert from "node:assert/strict";
import test from "node:test";
import { ownershipOptOutFromEnv, planShellInstallation } from "../src/ownership.ts";

test("ownership opt-out is the host's explicit PI_NO_PROCESS_OWNERSHIP=1", () => {
  assert.equal(ownershipOptOutFromEnv({}), false);
  assert.equal(ownershipOptOutFromEnv({ PI_NO_PROCESS_OWNERSHIP: "0" }), false);
  assert.equal(ownershipOptOutFromEnv({ PI_NO_PROCESS_OWNERSHIP: "1" }), true);
});

test("enabled ownership keeps both native backends", () => {
  const plan = planShellInstallation({
    ownershipOptOut: false,
    activeTools: ["read", "bash", "powershell", "process_list", "process_kill"],
  });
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
