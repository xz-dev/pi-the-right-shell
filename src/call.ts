import { runMemoryPrivateInquiry } from "pi-extension-utils/private-inquiry-feedback";
import { decorate, saveTrace, type Trace } from "./history.ts";
import type { Call, Result, WrappedShellOptions } from "./wrap.ts";
import type { permissions } from "./permissions.ts";
import { preflight } from "./preflight.ts";
import { before, restore } from "./replay.ts";
import { capture, type Evidence } from "./review.ts";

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

export async function checked(options: WrappedShellOptions, call: Call, auth: ReturnType<typeof permissions>, signal: AbortSignal): Promise<Result> {
  const { hooks, lease } = options;
  const { ctx, id, shell, input: { command: original } } = call;
  const parent = ctx.sessionManager;
  const session = parent.getSessionId();
  const leaf = parent.getLeafId?.();
  const current = () => !signal.aborted && parent.getSessionId() === session &&
    (!leaf || parent.getBranch().some((entry) => entry.id === leaf));
  const trace: Trace = { toolCallId: id, shell, original, steps: [], corrections: 0, outcome: "stopped" };
  const { steps } = trace;
  let open: ReturnType<typeof capture>;
  try { open = capture(hooks, call); } catch { /* A missing snapshot disables review, not checked execution. */ }
  let last: { command: string; result: Result; count: number } | undefined;
  let replay: import("./replay.ts").Replay = { kind: "clean" };
  let diagnostic = "No command executed";
  let warning: string | undefined;
  let reviewed = false;
  let evidence: Evidence | undefined;
  const attempted = new Set<string>();

  async function run(candidate: Call) {
    const command = candidate.input.command;
    candidate.signal?.throwIfAborted();
    const assess = options.bash?.operations || options.bash?.spawnHook ? undefined : before(candidate, lease);
    if (!current()) throw new Error("Stale shell call");
    evidence = undefined;
    let result: Result;
    try {
      result = await candidate.run(candidate.signal && candidate.signal !== signal
        ? AbortSignal.any([signal, candidate.signal]) : signal);
    } catch (error) {
      // Nested dispatch converts throws to outcomes. Never reuse evidence from before this attempt.
      trace.outcome = "termination unconfirmed";
      steps.push(`Attempted (termination unconfirmed): ${command}`);
      last = { command, result: failure(error instanceof Error ? error.message : String(error)), count: trace.corrections };
      throw error;
    }
    last = { command, result, count: trace.corrections };
    const data = result.structuredContent;
    const exit = data && typeof data === "object" && "exit_code" in data ? data.exit_code : undefined;
    steps.push(`Executed (exit ${exit ?? "unknown"}): ${command}`);
    if (typeof exit !== "number" || exit === 0) {
      trace.outcome = exit === 0 ? "success" : "no exit status";
    } else {
      trace.outcome = "nonzero exit";
      try { replay = assess?.(exit) ?? { kind: "unknown" }; } catch { replay = { kind: "unknown" }; }
      const output = result.content.flatMap((b) => b.type === "text" ? [b.text] : []).join("\n").slice(-4096);
      evidence = { current: command, remaining: 3 - trace.corrections, exitCode: exit, output };
    }
    return result;
  }

  async function check(command: string) {
    const parsed = options.check
      ? await options.check({ shell, command, commandPrefix: call.prefix, shellPath: options.shellPath,
          powershellPath: options.powershellPath, signal })
      : await preflight(shell, command, { cwd: ctx.cwd || options.cwd, shellPath: call.shellPath, prefix: call.prefix, signal });
    if (!current()) return false;
    if (parsed.kind === "valid") {
      steps.push(`Check passed: ${command}`);
      return true;
    }
    diagnostic = parsed.diagnostic.slice(0, 2048);
    steps.push(`Check ${parsed.kind}: ${diagnostic}`);
    trace.outcome = parsed.kind === "invalid" ? "invalid syntax" : "checker unavailable";
    evidence = parsed.kind === "invalid" ? { current: command, remaining: 3 - trace.corrections, diagnostic } : undefined;
    return false;
  }

  try {
    if (await check(original)) {
      attempted.add(original);
      await run(call);
    }
    if (evidence && current()) {
      reviewed = true;
      const inquiry = await runMemoryPrivateInquiry({ wholeAttemptLimit: 1, signal, isCurrent: current,
        async runAttempt() {
          if (!open) return { kind: "setup-error", error: "No parent snapshot or model" };
          const review = open(signal, current);
          while (evidence && trace.corrections < 3 && current()) {
            const decision = await review(evidence);
            if (!current()) return { kind: "cancelled" };
            if (!decision) return { kind: "invalid", error: "Invalid submission" };
            steps.push(`${decision.action}: ${decision.reason}`);
            if (decision.action === "ACCEPT") { trace.outcome = "accepted"; break; }
            const { command, skipCheck } = decision;
            trace.corrections++;
            steps.push(`Proposal ${trace.corrections}${skipCheck ? " (skipCheck)" : ""}: ${command}`);
            if (!skipCheck && !(await check(command))) continue;
            if (!current() || attempted.has(command) || !correction(original, command)) {
              trace.outcome = "duplicate or unsafe correction";
              break;
            }
            let ran = false;
            trace.outcome = "authorization refused";
            const outcome = await auth.request(call, command, signal, async (nested) => {
              if (!current() || nested.signal?.aborted) return failure("Stale shell call");
              steps.push(`Authorized; prior effects: ${replay.kind}`);
              const status = restore(replay, current, steps);
              if (status !== "ready" || !current()) {
                trace.outcome = "replay refused";
                if (status === "uncertain" && replay.kind === "directory") {
                  warning = `Restoration unconfirmed: ${replay.path}`;
                  steps.push(warning);
                }
                return failure(warning ?? trace.outcome);
              }
              attempted.add(command);
              ran = true;
              return run(nested);
            });
            if (!ran || !outcome) break;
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
    if (!last) return failure(`Nothing ran. ${diagnostic}${reviewed ? ` (shell_history toolCallId=${id})` : ""}`);
    const result = decorate(last.result, original, last.command, last.count, id);
    return warning ? { ...result, content: [{ type: "text", text: warning }, ...result.content] } : result;
  } finally {
    if (reviewed && current()) saveTrace({ appendEntry: (_, data) => hooks.appendEntry(data) }, trace);
  }
}
