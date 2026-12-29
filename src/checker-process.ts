import { spawn } from "node:child_process";

export interface ProcessOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: Error;
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("This operation was aborted");
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError(signal);
}

export async function runCheckerProcess(
  file: string,
  args: string[],
  input: string,
  { cwd, signal }: { cwd: string; signal?: AbortSignal },
  timeoutMs: number,
  env: NodeJS.ProcessEnv,
): Promise<ProcessOutcome> {
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, env, windowsHide: true });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let timeoutRequested = false;
    let settled = false;

    const onAbort = () => { child.kill("SIGKILL"); };
    const timer = setTimeout(() => {
      timeoutRequested = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    function finish(code: number | null, exitSignal: NodeJS.Signals | null, spawnError?: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      if (signal?.aborted) return reject(abortError(signal));
      resolve({
        code, signal: exitSignal, spawnError,
        // A delayed timer can signal an already-exited child before Node reports its exit code.
        timedOut: timeoutRequested && exitSignal === "SIGKILL",
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      });
    }

    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.once("error", error => finish(null, null, error));
    child.once("close", finish);
    signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}
