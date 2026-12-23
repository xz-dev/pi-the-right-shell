import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { getPowerShellConfig, getShellConfig } from "@earendil-works/pi-coding-agent";

export type PreflightShell = "bash" | "powershell";
export interface PreflightOptions {
  cwd: string;
  shellPath?: string;
  prefix?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}
export type PreflightResult =
  | { kind: "valid" }
  | { kind: "invalid" | "error"; diagnostic: string };

type CheckResult = PreflightResult;

interface ProcessOutcome {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  spawnError?: Error;
}

const DEFAULT_TIMEOUT_MS = 5_000;
const MAX_DIAGNOSTIC_CHARS = 4_000;
const POWERSHELL_OK = "PI_THE_RIGHT_SHELL_PARSE_OK";
const POWERSHELL_ERRORS = "PI_THE_RIGHT_SHELL_PARSE_ERRORS:";
// The command under check is stdin data. It is never concatenated into this fixed program.
const POWERSHELL_HELPER = 'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}; ' +
  '$inputStream = [Console]::OpenStandardInput(); $memory = New-Object System.IO.MemoryStream; ' +
  '$inputStream.CopyTo($memory); $text = [System.Text.Encoding]::UTF8.GetString($memory.ToArray()); ' +
  '$tokens = $null; $errors = $null; ' +
  '[void][System.Management.Automation.Language.Parser]::ParseInput($text, [ref]$tokens, [ref]$errors); ' +
  'if ($errors.Count -gt 0) { $items = @(); foreach ($parseError in $errors) { ' +
  '$items += [ordered]@{ message = $parseError.Message; line = $parseError.Extent.StartLineNumber; column = $parseError.Extent.StartColumnNumber; endLine = $parseError.Extent.EndLineNumber; endColumn = $parseError.Extent.EndColumnNumber } }; ' +
  `Write-Output ('${POWERSHELL_ERRORS}' + (ConvertTo-Json -InputObject $items -Compress)); exit 2 }; ` +
  `Write-Output '${POWERSHELL_OK}'; exit 0`;
const POWERSHELL_ARGS = ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_HELPER];
const HEREDOC_EOF_WARNING = /warning: here-document at line \d+ delimited by end-of-file/;

export async function preflight(
  shell: "bash" | "powershell",
  command: string,
  options: PreflightOptions,
): Promise<PreflightResult> {
  throwIfAborted(options.signal);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { kind: "error", diagnostic: "Preflight timeoutMs must be a positive finite number." };
  }
  return shell === "bash" ? preflightBash(command, options, timeoutMs) : preflightPowerShell(command, options, timeoutMs);
}

async function preflightBash(command: string, options: PreflightOptions, timeoutMs: number): Promise<PreflightResult> {
  const resolved = resolveBashShell(options.shellPath);
  if ("error" in resolved) return { kind: "error", diagnostic: resolved.error };

  const dialect = await probeBashDialect(resolved.shell, options, timeoutMs);
  if (dialect) return { kind: "error", diagnostic: dialect };

  const effective = options.prefix ? `${options.prefix}\n${command}` : command;
  const result = await checkBashScript(resolved.shell, effective, options, timeoutMs);
  if (result.kind !== "invalid" || !options.prefix) return result;

  // A prefix belongs to the host, not to the editable command. If it cannot stand as valid
  // shell syntax and the effective script still fails, this is host setup rather than a command defect.
  const prefixResult = await checkBashScript(resolved.shell, options.prefix, options, timeoutMs);
  if (prefixResult.kind === "error") return prefixResult;
  if (prefixResult.kind === "invalid") {
    return {
      kind: "error",
      diagnostic: boundDiagnostic(`Bash command prefix failed syntax checking; this is host setup, not the submitted command.\n${prefixResult.diagnostic}`),
    };
  }
  return result;
}

async function probeBashDialect(shell: string, options: PreflightOptions, timeoutMs: number): Promise<string | undefined> {
  // Bash invoked as sh selects a different dialect but prints the same --version.
  if (/(^|[/\\])sh(?:\.exe)?$/i.test(shell)) return `Unsupported Bash dialect at ${shell}.`;
  const probe = await runProcess(shell, ["--version"], "", options, timeoutMs);
  if (probe.timedOut) return `Bash dialect probe timed out after ${timeoutMs} ms for ${shell}.`;
  if (probe.spawnError) return `Bash syntax checker failed to start: ${probe.spawnError.message}`;
  if (probe.code !== 0 || !/^GNU bash, version /m.test(probe.stdout)) {
    const detail = firstDetail(probe.stderr, probe.stdout, probe.code, probe.signal);
    return `Unsupported Bash dialect at ${shell}: expected GNU bash.${detail ? ` ${detail}` : ""}`;
  }
  return undefined;
}

async function checkBashScript(shell: string, script: string, options: PreflightOptions, timeoutMs: number): Promise<CheckResult> {
  const result = await runProcess(shell, ["--noprofile", "--norc", "-n"], script, options, timeoutMs);
  if (result.timedOut) return { kind: "error", diagnostic: `Bash syntax checker timed out after ${timeoutMs} ms.` };
  if (result.spawnError) return { kind: "error", diagnostic: `Bash syntax checker failed to start: ${result.spawnError.message}` };
  if (result.code === null) {
    return { kind: "error", diagnostic: `Bash syntax checker terminated by signal ${result.signal ?? "unknown"}.` };
  }
  const stderr = result.stderr.trim();
  if (result.code === 0) {
    if (HEREDOC_EOF_WARNING.test(result.stderr)) {
      return { kind: "invalid", diagnostic: boundDiagnostic(`Bash syntax error:\n${stderr}`) };
    }
    // bash -n can emit warnings unrelated to syntax validity; they are not command defects.
    return { kind: "valid" };
  }
  if (result.code !== 2 || !stderr) {
    return {
      kind: "error",
        diagnostic: `Bash syntax checker failed (status ${result.code}).`,
    };
  }
  return { kind: "invalid", diagnostic: boundDiagnostic(`Bash syntax error:\n${stderr}`) };
}

async function preflightPowerShell(command: string, options: PreflightOptions, timeoutMs: number): Promise<PreflightResult> {
  const resolved = resolvePowerShell(options.shellPath);
  if ("error" in resolved) return { kind: "error", diagnostic: resolved.error };

  const result = await runProcess(resolved.shell, POWERSHELL_ARGS, command, options, timeoutMs);
  if (result.timedOut) return { kind: "error", diagnostic: `PowerShell syntax checker timed out after ${timeoutMs} ms.` };
  if (result.spawnError) return { kind: "error", diagnostic: `PowerShell syntax checker failed to start: ${result.spawnError.message}` };
  if (result.code === 0 && result.stdout.trim() === POWERSHELL_OK) return { kind: "valid" };
  if (result.code === 2) {
    const invalid = parsePowerShellDiagnostic(result.stdout);
    if (invalid) return { kind: "invalid", diagnostic: invalid };
  }
  const detail = firstDetail(result.stderr, result.stdout, result.code, result.signal);
  return {
    kind: "error",
    diagnostic: boundDiagnostic(`PowerShell syntax checker failed or has an unsupported dialect.${detail ? ` ${detail}` : ""}`),
  };
}

function parsePowerShellDiagnostic(stdout: string): string | undefined {
  const line = stdout.split(/\r?\n/).find((item) => item.startsWith(POWERSHELL_ERRORS));
  if (!line) return undefined;
  try {
    const value: unknown = JSON.parse(line.slice(POWERSHELL_ERRORS.length));
    if (!Array.isArray(value) || value.length === 0) return undefined;
    const parts: string[] = [];
    for (const item of value.slice(0, 10)) {
      if (typeof item !== "object" || item === null) return undefined;
      const parseError = item as Record<string, unknown>;
      if (typeof parseError.message !== "string" || typeof parseError.line !== "number" || typeof parseError.column !== "number") {
        return undefined;
      }
      parts.push(`line ${parseError.line}, column ${parseError.column}: ${parseError.message.replace(/\s+/g, " ").trim()}`);
    }
    const remaining = value.length > parts.length ? `; and ${value.length - parts.length} more parse error(s)` : "";
    return boundDiagnostic(`PowerShell syntax error: ${parts.join("; ")}${remaining}`);
  } catch {
    return undefined;
  }
}

interface RunOptions {
  cwd: string;
  signal?: AbortSignal;
}

async function runProcess(
  file: string,
  args: string[],
  input: string,
  options: RunOptions,
  timeoutMs: number,
): Promise<ProcessOutcome> {
  throwIfAborted(options.signal);
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, {
      cwd: options.cwd,
      env: checkerEnvironment(),
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const finish = (outcome: ProcessOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (aborted || options.signal?.aborted) {
        reject(abortError(options.signal));
        return;
      }
      resolve(outcome);
    };
    const onAbort = () => {
      aborted = true;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.once("error", (error) => {
      finish({
        code: null, signal: null, timedOut, spawnError: error,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    child.once("close", (code, signal) => {
      finish({
        code, signal, timedOut,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

function checkerEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LANG: "C", LC_ALL: "C" };
  // bash sources BASH_ENV even for many non-interactive invocations; ENV is the POSIX-shell equivalent.
  delete env.BASH_ENV;
  delete env.ENV;
  return env;
}

function abortError(signal?: AbortSignal): Error {
  if (signal?.reason instanceof Error) return signal.reason;
  const error = new Error("This operation was aborted");
  error.name = "AbortError";
  return error;
}

function throwIfAborted(signal?: AbortSignal) {
  if (signal?.aborted) throw abortError(signal);
}

function resolveBashShell(customShellPath?: string): { shell: string } | { error: string } {
  try {
    return { shell: getShellConfig(customShellPath).shell };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function resolvePowerShell(customShellPath?: string): { shell: string } | { error: string } {
  if (customShellPath) {
    return shellPathExists(customShellPath)
      ? { shell: customShellPath }
      : { error: `PowerShell syntax checker not found: ${customShellPath}` };
  }
  try {
    return { shell: getPowerShellConfig().shell };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: process.platform === "win32" ? message : `PowerShell preflight is unsupported without an explicit shellPath. ${message}` };
  }
}

function shellPathExists(path: string): boolean {
  try {
    accessSync(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function firstDetail(stderr: string, stdout: string, code: number | null, signal: NodeJS.Signals | null): string {
  const detail = (stderr.trim() || stdout.trim()).slice(0, MAX_DIAGNOSTIC_CHARS);
  if (detail) return detail;
  if (code !== null) return `Checker exited with status ${code}.`;
  if (signal) return `Checker terminated by signal ${signal}.`;
  return "";
}

function boundDiagnostic(diagnostic: string): string {
  return diagnostic.length <= MAX_DIAGNOSTIC_CHARS ? diagnostic : `${diagnostic.slice(0, MAX_DIAGNOSTIC_CHARS)}…`;
}
