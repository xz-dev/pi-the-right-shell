import { getShellConfig, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { runMemoryPrivateInquiry } from "pi-extension-utils/private-inquiry-feedback";
import { decorate, registerHistory, saveTrace, type Trace } from "./src/history.ts";
import { registerShells, type Call, type Result } from "./src/native.ts";
import { permissions } from "./src/permissions.ts";
import { preflight } from "./src/preflight.ts";
import { checkedSyntax } from "./src/interpreters.ts";
import { exitCode, output, recovery, type Plan } from "./src/replay.ts";
import { capture, judge, type Evidence } from "./src/review.ts";

function failure(text: string): Result {
  return { content: [{ type: "text", text }], details: undefined, isError: true };
}

// Review is advice, not permission to add a command, redirect output or change a target.
function correction(original: string, next: string) {
  // A quote edit can expose a previously literal operator. Only change quoting in a
  // plain suffix; never accept command substitution or an altered escape sequence.
  if (/[`$()\\]/.test(original + next)) return false;
  if (/["']/.test(original + next)) {
    let first = 0;
    while (first < original.length && original[first] === next[first]) first++;
    if (/[^\w .:'"-]/.test(original.slice(first) + next.slice(first))) return false;
  }
  const words = (s: string) => s.replace(/["']/g, "").trim().split(/\s+/);
  const a = words(original), b = words(next);
  if (a.length !== b.length || next.includes("\0") || /(?:\|\||&&|[;\n])\s*(?:true|exit\s+0|:)(?:\s|$)/i.test(next)) return false;
  if (original.replace(/[^\n\r;&|<>$()#]/g, "") !== next.replace(/[^\n\r;&|<>$()#]/g, "")) return false;
  return a.every((word, i) => {
    const other = b[i];
    if (word === other) return true;
    if (i && !["&&", "||", ";", "|"].includes(a[i - 1]) && !(word.startsWith("-") && other.startsWith("-"))) return false;
    if (!/^-*[\w-]+$/.test(word) || !/^-*[\w-]+$/.test(other)) return false;
    let j = 0;
    while (j < word.length && word[j] === other[j]) j++;
    return word.slice(j + 1) === other.slice(j + 1) || word.slice(j) === other.slice(j + 1) ||
      word.slice(j + 1) === other.slice(j) || (word[j] === other[j + 1] && word[j + 1] === other[j] &&
        word.slice(j + 2) === other.slice(j + 2));
  });
}

export default function rightShell(pi: ExtensionAPI) {
  install(pi);
}

export function install(pi: ExtensionAPI) {
  const auth = permissions(pi);
  registerHistory(pi);
  const running = new Set<AbortController>();
  function stop() { for (const controller of running) controller.abort(); }
  pi.on("session_shutdown", stop);
  pi.on("session_tree", stop);
  registerShells(pi, async (call) => {
    const authorized = auth.reenter(call);
    if (authorized) return authorized;
    const controller = new AbortController();
    running.add(controller);
    const signal = call.signal ? AbortSignal.any([controller.signal, call.signal]) : controller.signal;
    try {
      signal.throwIfAborted();
      if (call.input.skipCheck === true) return await call.run(signal);
      return await checked(pi, call, auth, signal);
    } finally {
      running.delete(controller);
    }
  });
}

async function checked(pi: ExtensionAPI, call: Call, auth: ReturnType<typeof permissions>, signal: AbortSignal): Promise<Result> {
  const { ctx, id, shell, input: { command: original } } = call;
  const parent = ctx.sessionManager;
  const session = parent.getSessionId();
  const leaf = parent.getLeafId();
  const current = () => !signal.aborted && parent.getSessionId() === session &&
    (!leaf || parent.getBranch().some((entry) => entry.id === leaf));
  const trace: Trace = { toolCallId: id, shell, original, steps: [], corrections: 0, outcome: "stopped" };
  const { steps } = trace;
  let open: ReturnType<typeof capture>;
  let continuation: ReturnType<NonNullable<typeof open>> | undefined;
  try { open = capture(pi, call); } catch { /* A missing snapshot disables review, not checked execution. */ }
  let last: { command: string; result: Result; count: number } | undefined;
  const setup = call.input.shell === undefined && shell === "bash"
    ? `Fixed default interpreter: ${getShellConfig(call.shellPath).shell}. Host prefix reapplied before every default-shell execution (including default undo): ${JSON.stringify(call.prefix ?? "")}`
    : `Fixed interpreter: ${shell}. No host prefix on explicit selectors. Omitted undo selector uses the host default and its configured setup.`;
  steps.push(call.argv ? `Interpreter argv: ${JSON.stringify(call.argv)}` : setup);
  const replay = recovery(auth, current, steps);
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
      result = await candidate.run(active);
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
    const parsed = call.input.shell === undefined
      ? await preflight(shell === "powershell" ? "powershell" : "bash", command, { cwd: ctx.cwd, shellPath: call.shellPath, prefix: call.prefix, signal })
      : await checkedSyntax(call.input.shell, command, { cwd: ctx.cwd, signal });
    if (!current()) return false;
    if (parsed.kind === "none" || parsed.kind === "valid") {
      steps.push(parsed.kind === "none" ? "No checker selected" : `Check passed: ${command}`);
      return true;
    }
    if (!("diagnostic" in parsed)) return false;
    diagnostic = parsed.diagnostic.slice(0, 2048);
    steps.push(`Check ${parsed.kind}: ${diagnostic}`);
    trace.outcome = parsed.kind === "error" ? "checker unavailable" : "invalid syntax";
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
            const prior = [setup, ...replay.outstanding].join("\n");
            const verdict = await judge(call, { ...evidence, prior }, signal);
            if (!current()) return { kind: "cancelled" };
            steps.push(verdict === "fallback" ? "Jev unavailable: main model fallback" : `Jev: ${verdict}`);
            if (verdict === "ACCEPT") { trace.outcome = "accepted"; break; }
            if (!open) return { kind: "setup-error", error: "No parent snapshot or model" };
            continuation ??= open(signal, current);
            const decision = await continuation.review({ ...evidence, verdict, prior });
            if (!current()) return { kind: "cancelled" };
            if (!decision) return { kind: "invalid", error: "Invalid submission" };
            steps.push(`${decision.action}: ${decision.reason}`);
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
            if (shellSyntax && !correction(original, command)) {
              trace.outcome = "unsafe correction";
              break;
            }
            evidence = undefined;
            trace.outcome = "authorization refused";
            const input = { ...call.input, command, ...(skipCheck ? { skipCheck: true } : {}) };
            const outcome = await auth.request(call, "replacement", input, signal, async (nested) => {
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
    if (!last) return failure(`Target not executed. ${warning ?? diagnostic}${reviewed ? ` (shell_history toolCallId=${id})` : ""}`);
    const result = decorate(last.result, original, last.command, last.count, id);
    return warning ? { ...result, content: [{ type: "text", text: warning }, ...result.content] } : result;
  } finally {
    // The provider keeps resources by child ID even after the parent branch becomes stale.
    try { continuation?.release(); } catch {
      steps.push("Private session resource cleanup failed");
      console.warn("pi-the-right-shell: private session resource cleanup failed");
    }
    if (reviewed && current()) saveTrace(pi, trace);
  }
}
