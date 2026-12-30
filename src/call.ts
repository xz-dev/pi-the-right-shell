import { getShellConfig } from "@earendil-works/pi-coding-agent";
import { runMemoryPrivateInquiry } from "pi-extension-utils/private-inquiry-feedback";
import { decorate, saveTrace, type Trace } from "./history.ts";
import type { Call, Result } from "./native.ts";
import type { WrappedShellOptions } from "./wrap.ts";
import { shellProgress } from "./progress.ts";
import type { permissions } from "./permissions.ts";
import { preflight } from "./preflight.ts";
import { checkedSyntax } from "./interpreters.ts";
import { exitCode, output, recovery, type Plan } from "./replay.ts";
import { bindReview, type Evidence } from "./review.ts";
import { preclassify } from "./jev.ts";

function failure(text: string): Result {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

function unsafeShellRewrite(original: string, next: string) {
  if (/(?:^|\|\||&&|[;\n])\s*(?:true|exit\s+0|:)(?:\s|$)/i.test(next)) return true;
  // Ignore quoted arguments without operators, but reject edits that expose a literal operator.
  const syntax = (s: string) => (s.match(/\$\((?!\()|[`'"\\;&|<>\r\n#]/g) ?? [])
    .join("").replace(/''|""/g, "").replace(/['"\\]+$/, "");
  return syntax(original) !== syntax(next);
}

export async function checked(options: WrappedShellOptions, call: Call, auth: ReturnType<typeof permissions>, signal: AbortSignal): Promise<Result> {
  const { hooks } = options;
  const { ctx, id, shell, input: { command: original } } = call;
  const parent = ctx.sessionManager;
  const session = parent.getSessionId();
  const leaf = parent.getLeafId?.();
  const current = () => !signal.aborted && parent.getSessionId() === session &&
    (!leaf || parent.getLeafId() === leaf || parent.getBranch().some((entry) => entry.id === leaf));
  const trace: Trace = { toolCallId: id, shell, original, steps: [], corrections: 0, outcome: "stopped" };
  const progress = shellProgress(call, trace);
  const { steps } = trace;
  let open: ReturnType<typeof bindReview>;
  let continuation: ReturnType<NonNullable<typeof open>>;
  try { open = bindReview(hooks, call, leaf); } catch { /* Missing settings disable review, not checked execution. */ }
  let last: { command: string; result: Result; count: number } | undefined;
  const setup = call.input.shell === undefined && shell === "bash"
    ? `Fixed default interpreter: ${getShellConfig(call.shellPath).shell}. Host prefix reapplied before every default-shell execution (including default undo): ${JSON.stringify(call.prefix ?? "")}`
    : call.nativeTool === "powershell"
    ? "Fixed interpreter: PowerShell. An omitted undo selector uses this same PowerShell backend."
    : `Fixed interpreter: ${shell}. No host prefix on explicit selectors. Omitted undo selector uses the host default and its configured setup.`;
  steps.push(call.argv ? `Interpreter argv: ${JSON.stringify(call.argv)}` : setup);
  const customWrapper = call.nativeTool === "bash" && call.shellPath &&
    !["/bin/bash", "/usr/bin/bash", "/bin/sh", "/usr/bin/sh"].includes(call.shellPath);
  const replay = recovery(auth, current, steps, progress.stage);
  let diagnostic = "No command executed";
  let reviewed = false;
  let evidence: Evidence | undefined;
  const attempted = new Set<string>();

  async function run(candidate: Call, plan?: Plan) {
    const { command } = candidate.input;
    const active = candidate.signal && candidate.signal !== signal ? AbortSignal.any([signal, candidate.signal]) : signal;
    evidence = undefined;
    const guard = await replay.prepare(candidate, active, plan);
    if (!current() || active.aborted) return failure("Stale shell call");
    if (guard.kind !== "ready") {
      diagnostic = guard.diagnostic.slice(0, 2048);
      trace.outcome = guard.kind === "invalid" ? "invalid syntax" : "execution stopped";
      steps.push(`Check ${guard.kind}: ${diagnostic}`);
      if (guard.kind === "invalid") evidence = { current: command, remaining: 3 - trace.corrections, diagnostic };
      return failure(diagnostic);
    }
    let result: Result;
    try {
      result = await progress.run(candidate, active);
    } catch (error) {
      // Nested dispatch converts throws to outcomes. Never reuse evidence from before this attempt.
      trace.outcome = "termination unconfirmed";
      steps.push(`Attempted (termination unconfirmed): ${command}`);
      last = { command, result: failure(error instanceof Error ? error.message : String(error)), count: trace.corrections };
      throw error;
    }
    last = { command, result, count: trace.corrections };
    const exit = exitCode(result);
    steps.push(`Executed (exit ${exit ?? "unknown"}): ${command}`);
    if (typeof exit !== "number" || exit === 0) {
      trace.outcome = exit === 0 ? "success" : "no exit status";
    } else {
      trace.outcome = "nonzero exit";
      replay.outstanding.push(`Target ${shell} (exit ${exit}): ${command}`);
      evidence = { current: command, remaining: 3 - trace.corrections, exitCode: exit, output: output(result) };
    }
    return result;
  }

  async function check(command: string) {
    evidence = undefined;
    if (call.input.check) return true;
    progress.stage("Checking syntax");
    const cwd = options.cwd || ctx.cwd;
    const parsed = options.check
      ? await options.check({ shell: shell === "powershell" ? "powershell" : "bash", command, commandPrefix: call.prefix,
          shellPath: options.shellPath, powershellPath: options.powershellPath, signal })
      : customWrapper
      ? { kind: "none" as const } // Unknown host wrappers support -c, not necessarily a parse-only mode.
      : call.input.shell === undefined
      ? await preflight(shell === "powershell" ? "powershell" : "bash", command, { cwd, shellPath: call.shellPath, prefix: call.prefix, signal })
      : await checkedSyntax(call.input.shell, command, { cwd, signal });
    if (!current()) return false;
    if (parsed.kind === "none" || parsed.kind === "valid") {
      steps.push(parsed.kind === "none" ? "No checker selected" : `Check passed: ${command}`);
      return true;
    }
    if (!("diagnostic" in parsed)) return false;
    diagnostic = parsed.diagnostic.slice(0, 2048);
    steps.push(`Check ${parsed.kind}: ${diagnostic}`);
    trace.outcome = parsed.kind === "invalid" ? "invalid syntax" : "checker unavailable";
    evidence = parsed.kind === "invalid" ? { current: command, remaining: 3 - trace.corrections, diagnostic } : undefined;
    return false;
  }

  try {
    attempted.add(original);
    if (await check(original)) {
      await run(call);
    }
    if (evidence && current()) {
      reviewed = true;
      const inquiry = await runMemoryPrivateInquiry({ wholeAttemptLimit: 1, signal, isCurrent: current,
        async runAttempt() {
          while (evidence && trace.corrections < 3 && current()) {
            const verdict = trace.corrections === 0 && last
              ? await preclassify(shell, original, last.result, signal, progress.stage) : undefined;
            if (!current()) return { kind: "cancelled" };
            if (verdict) steps.push(`Jev: ${verdict}`);
            if (verdict === "ACCEPT") { trace.outcome = "accepted"; break; }
            progress.stage("Reviewing");
            if (!current()) return { kind: "cancelled" };
            continuation ??= open?.(signal, current);
            if (!continuation) return { kind: "setup-error", error: "No parent snapshot or model" };
            const prior = [setup, ...replay.outstanding].join("\n").slice(0, 2048);
            const decision = await continuation.review({ ...evidence, prior }, verdict === "REWRITE");
            if (!current()) return { kind: "cancelled" };
            if (!decision) return { kind: "invalid", error: "Invalid submission" };
            steps.push(`Agent ${decision.action}: ${decision.reason}`);
            if (decision.action === "ACCEPT") { trace.outcome = "accepted"; break; }
            const { command, skipCheck } = decision;
            trace.corrections++;
            steps.push(`Proposal ${trace.corrections}${skipCheck ? " (skipCheck)" : ""}: ${command}`);
            steps.push(`Effects: ${decision.effects}${decision.undo ? `; proposed undo ${JSON.stringify(decision.undo)}` : ""}`);
            if (decision.effects === "unknown") { trace.outcome = "replay refused"; break; }
            if (!current() || attempted.has(command) || command.includes("\0")) {
              trace.outcome = "duplicate or unsafe correction";
              break;
            }
            attempted.add(command);
            if (!skipCheck && !(await check(command))) continue;
            const shellSyntax = call.input.shell === undefined || typeof call.input.shell === "string" &&
              /^(bash|sh|dash|ash|zsh|ksh93|ksh|mksh|fish|powershell|pwsh|cmd)$/.test(call.input.shell);
            if (shellSyntax && unsafeShellRewrite(original, command)) {
              trace.outcome = "unsafe correction";
              break;
            }
            evidence = undefined;
            trace.outcome = "authorization refused";
            const input = { ...call.input, command, ...(skipCheck && !call.nativeTool ? { skipCheck: true } : {}) };
            progress.stage("Waiting for approval");
            const outcome = await auth.request({ ...call, update: progress.stream }, "replacement", input, signal, async (nested) => {
              if (!current() || nested.signal?.aborted) return failure("Stale shell call");
              steps.push(`Authorized replacement: ${command}`);
              if (nested.argv) steps.push(`Interpreter argv: ${JSON.stringify(nested.argv)}`);
              return run(nested, decision);
            });
            if (!outcome) break;
            if (last && last.command === command) {
              last.result = outcome.isError ? { ...outcome.result, isError: true } : outcome.result;
            }
            if (skipCheck) break;
          }
          if (evidence && trace.corrections === 3 && ["nonzero exit", "invalid syntax"].includes(trace.outcome)) trace.outcome = "exhausted";
          return { kind: "decision", decision: trace.outcome };
        },
      });
      if (inquiry.kind !== "decision") trace.outcome = `review ${inquiry.kind}`;
    }
    const warning = replay.warning;
    if (warning) steps.push(warning);
    if (!last) {
      const error = failure(`Target not executed. ${warning ?? diagnostic}${reviewed ? ` (shell_history toolCallId=${id})` : ""}`);
      return progress.finish(error);
    }
    const result = decorate(last.result, original, last.command, last.count, id);
    return progress.finish(warning ? { ...result, content: [{ type: "text", text: warning }, ...result.content] } : result);
  } finally {
    // The provider keeps resources by child ID even after the parent branch becomes stale.
    try { continuation?.release(); } catch {
      steps.push("Private session resource cleanup failed");
      console.warn("pi-the-right-shell: private session resource cleanup failed");
    }
    if (reviewed && current()) saveTrace({ appendEntry: (_, data) => hooks.appendEntry(data) }, trace);
  }
}
