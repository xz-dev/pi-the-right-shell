import type { Call, Input, Result } from "./native.ts";
import type { permissions } from "./permissions.ts";

/** @deprecated Kept for callers of the original wrapper API. */
export interface WorkspaceLease { cwd: string; exclusive(): boolean }

type Undo = Pick<Input, "command" | "shell">;
export type Plan = { effects: "none" | "unknown" | "reversible"; undo?: Undo | Undo[] };
export type Guard = { kind: "ready" } | { kind: "invalid" | "stopped"; diagnostic: string };

export function exitCode(result: Result) {
  const data = result.structuredContent;
  return data && typeof data === "object" && "exit_code" in data && typeof data.exit_code === "number"
    ? data.exit_code : undefined;
}

export function output(result: Result) {
  return result.content.flatMap((b) => b.type === "text" ? [b.text] : []).join("\n").slice(-4096);
}

export function recovery(auth: ReturnType<typeof permissions>, current: () => boolean, steps: string[], stage: (label: string) => void) {
  const outstanding: string[] = [];
  let warning: string | undefined;
  const stopped = (diagnostic: string): Guard => ({ kind: "stopped", diagnostic });
  const denied = (): Result => ({ content: [{ type: "text", text: "Recovery stopped" }], isError: true, details: undefined });

  async function prepare(call: Call, signal: AbortSignal, plan?: Plan): Promise<Guard> {
    const { command, timeout, check, skipCheck } = call.input;
    const limits = timeout === undefined ? {} : { timeout };
    const live = () => current() && !signal.aborted && !call.signal?.aborted;
    if (!live() || plan?.effects === "unknown") return stopped("replay refused");
    const undo = plan?.undo;
    const actions = Array.isArray(undo) ? undo : undo ? [undo] : [];
    if (plan && ((plan.effects === "reversible") !== !!actions.length || (actions.length && !outstanding.length))) {
      return stopped("invalid recovery plan");
    }

    async function restore(parent: Call) {
      if (!actions.length) return live();
      for (const [index, step] of actions.entries()) {
        if (!live() || parent.signal?.aborted) return false;
        let ok = false;
        const label = `Undo ${index + 1}/${actions.length}`;
        stage(`${label} · Waiting for approval`);
        const result = await auth.request(parent, "undo", { ...step, ...limits }, signal, async (nested) => {
          if (!live() || parent.signal?.aborted || nested.signal?.aborted) return denied();
          steps.push(`Authorized undo ${index + 1}/${actions.length} (${nested.shell}): ${step.command}`);
          warning = `Restoration unconfirmed: undo ${index + 1}/${actions.length} did not complete successfully`;
          stage(label);
          const result = await nested.run(nested.signal ? AbortSignal.any([signal, nested.signal]) : signal);
          steps.push(`Undo exit ${exitCode(result) ?? "unknown"}`);
          ok = !result.isError && exitCode(result) === 0;
          return result;
        });
        if (!ok || !result || result.isError || exitCode(result.result) !== 0) return false;
        warning = `Restoration unconfirmed: only ${index + 1}/${actions.length} undo steps completed`;
      }
      warning = undefined;
      outstanding.length = 0;
      return live();
    }

    if (!check || skipCheck) return await restore(call) ? { kind: "ready" } : stopped(warning ?? "recovery refused");
    // Obtain checker permission first, but perform any required undo before repeating the checker.
    let checked: Result | undefined;
    stage("Checker · Waiting for approval");
    const outcome = await auth.request(call, "checker", { shell: check, command, ...limits }, signal, async (checker) => {
      steps.push(`Authorized checker: ${JSON.stringify(check)}`);
      if (!await restore(checker) || !live() || checker.signal?.aborted) return denied();
      outstanding.push(`External check ${JSON.stringify(check)} on ${command}`);
      stage("Running checker");
      checked = await checker.run(signal);
      steps.push(`Checker exit ${exitCode(checked) ?? "unknown"}`);
      return checked;
    });
    if (!live() || !outcome || !checked) return stopped(warning ?? (outcome && output(outcome.result) || "checker or undo refused"));
    const status = exitCode(checked);
    if (status === undefined || status !== exitCode(outcome.result)) return stopped("checker exit unconfirmed");
    if (status !== 0) return { kind: "invalid", diagnostic: output(checked) || `Checker exited ${status}` };
    return outcome.isError || checked.isError ? stopped("checker failed") : { kind: "ready" };
  }
  return { prepare, outstanding, get warning() { return warning; } };
}
