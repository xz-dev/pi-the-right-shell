import { stripVTControlCharacters } from "node:util";
import type { createBashToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Trace } from "./history.ts";
import type { Call, Result } from "./native.ts";
import { exitCode } from "./replay.ts";

interface Progress {
  fixes: number;
  runs: number;
  lastMs?: number;
  exit?: number;
  reviewed?: boolean;
  totalMs: number;
  live?: { stage: string; since: number; timeout?: number };
}

export function shellProgress(call: Call, trace: Trace) {
  const start = performance.now();
  let runs = 0;
  let lastMs: number | undefined;
  let previous: Result = { content: [], details: undefined };
  let live: Progress["live"];

  function snapshot(result: Result, reviewed = false): Result {
    const shellProgress: Progress = { fixes: trace.corrections, runs, lastMs, exit: exitCode(previous), reviewed,
      totalMs: (live?.since ?? performance.now()) - start, live };
    const details = { ...result.details, shellProgress };
    return { ...result, details };
  }

  function stage(stage: string, timeout?: number) {
    live = { stage, since: performance.now(), timeout };
    call.update?.(snapshot(previous));
  }

  const stream: Call["update"] = call.update ? result => call.update?.(snapshot(result)) : undefined;
  return {
    stage, stream,
    async run(candidate: Call, signal: AbortSignal) {
      runs++;
      previous = { content: [], details: undefined };
      stage("Running", candidate.input.timeout);
      const before = performance.now();
      try {
        // Nested calls already stream through the host's authorized replacement callback.
        previous = await candidate.run(signal, candidate === call ? stream : candidate.update);
        return previous;
      } finally {
        lastMs = performance.now() - before;
        live = undefined;
      }
    },
    finish(result: Result) {
      live = undefined;
      return snapshot(result, trace.outcome === "accepted");
    },
  };
}

function seconds(ms: number) {
  return `${Number((Math.max(0, ms) / 1000).toFixed(1))}s`;
}

function footer(p: Progress, durationMs?: number) {
  const retries = Math.max(0, p.runs - 1);
  const parts: string[] = [];
  if (p.exit !== undefined) parts.push(`Exit ${p.exit}`);
  if (p.live) {
    const { stage, since, timeout } = p.live;
    const elapsed = performance.now() - since;
    if (p.fixes) parts.push(`Fix ${p.fixes}/3`);
    if (retries) parts.push(`Retry ${retries}`);
    parts.push(stage, seconds(elapsed) + (timeout ? ` / ${timeout}s` : ""));
    if (p.lastMs !== undefined && stage !== "Running") parts.push(`last run ${seconds(p.lastMs)}`);
    parts.push(`total ${seconds(p.totalMs + elapsed)}`);
  } else {
    if (p.reviewed && !p.fixes) parts.push("Reviewed");
    parts.push(`${p.fixes} ${p.fixes === 1 ? "fix" : "fixes"}`, `${retries} ${retries === 1 ? "retry" : "retries"}`,
      p.lastMs === undefined ? "Not run" : `last run ${seconds(p.lastMs)}`, `total ${seconds(durationMs ?? p.totalMs)}`);
  }
  return parts.join(" · ");
}

type Renderer = NonNullable<ReturnType<typeof createBashToolDefinition>["renderResult"]>;

// Pi owns output, folding, truncation and the one-second redraw. Only replace its timer Text.
export function progressRenderer(render: Renderer): Renderer {
  return (result, options, theme, context) => {
    const state = context.state as typeof context.state & { shellProgress?: Progress };
    let progress = (result.details as { shellProgress?: Progress } | undefined)?.shellProgress;
    if (options.isPartial) state.shellProgress = progress;
    // Native timeout and cancellation throw, so Pi creates the final error without details.
    else if (!progress && state.shellProgress && context.isError) {
      const { live, ...prior } = state.shellProgress;
      if (live) {
        const elapsed = performance.now() - live.since;
        prior.totalMs += elapsed;
        if (live.stage === "Running") prior.lastMs = elapsed;
      }
      state.shellProgress = prior;
      progress = prior;
    }
    if (!progress) return render(result, options, theme, context);
    const component = render(result, options, theme, options.isPartial ? context : {
      ...context, durationMs: context.durationMs ?? progress.totalMs,
    });
    if (options.isPartial && context.state.startedAt === undefined) return component;
    if (!("children" in component) || !Array.isArray(component.children)) return component;
    const timer = component.children.at(-1) as { render(width: number): readonly string[]; setText?(text: string): void } | undefined;
    if (timer?.setText && /^(Elapsed|Took) \d/.test(stripVTControlCharacters(timer.render(100).join("")).trim())) {
      timer.setText(`\n${theme.fg("muted", footer(progress, context.durationMs))}`);
    }
    return component;
  };
}
