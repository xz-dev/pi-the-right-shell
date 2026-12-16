import { spawn, type SpawnOptions } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { basename } from "node:path";
import { getShellConfig } from "@earendil-works/pi-coding-agent";
import type { ShellName } from "./ownership.ts";

const CHECK_TIMEOUT_MS = 10_000;
const HERE_DOCUMENT_WARNING = /warning: here-document at line \d+ delimited by end-of-file/;

export type CheckResult =
  | { readonly kind: "valid" }
  | { readonly kind: "invalid"; readonly diagnostic: string }
  | { readonly kind: "host-error"; readonly diagnostic: string };

export interface CheckRequest {
  readonly shell: ShellName;
  readonly command: string;
  readonly commandPrefix?: string;
  readonly shellPath?: string;
  readonly signal?: AbortSignal;
  readonly powershellPath?: string;
}

/** Fixed parser. The command is passed only as environment data, never spliced into this text. */
export const POWERSHELL_PARSE_HELPER = `
$ErrorActionPreference = 'Stop'
$command = [Environment]::GetEnvironmentVariable('PI_RIGHT_SHELL_PARSE_INPUT')
if ($null -eq $command) { Write-Output 'checker did not receive command text'; exit 2 }
$tokens = $null
$parseErrors = $null
[void][System.Management.Automation.Language.Parser]::ParseInput($command, [ref]$tokens, [ref]$parseErrors)
if ($parseErrors -and $parseErrors.Count -gt 0) {
  foreach ($parseError in $parseErrors) {
    Write-Output ('{0}:{1}:{2}' -f $parseError.Extent.StartLineNumber, $parseError.Extent.StartColumnNumber, $parseError.Message)
  }
  exit 1
}
exit 0
`.trim();

export function effectiveScript(command: string, commandPrefix?: string): string {
  return commandPrefix ? `${commandPrefix}\n${command}` : command;
}

function bashDialect(shellPath: string): boolean {
  const name = basename(shellPath).toLowerCase();
  return name === "bash" || name === "bash.exe";
}

function powershellDialect(shellPath: string): boolean {
  const name = basename(shellPath).toLowerCase();
  return name === "pwsh" || name === "pwsh.exe" || name === "powershell" || name === "powershell.exe";
}

async function findOnPath(names: readonly string[]): Promise<string | undefined> {
  const entries = (process.env.PATH ?? "").split(":").filter(Boolean);
  for (const name of names) {
    for (const entry of entries) {
      const candidate = `${entry}/${name}`;
      try {
        await access(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Keep looking.
      }
    }
  }
  return undefined;
}

export function interpretBashCheck(exitCode: number | null, stderr: string): CheckResult {
  if (HERE_DOCUMENT_WARNING.test(stderr)) {
    return { kind: "invalid", diagnostic: stderr.trim() || "Unterminated here-document." };
  }
  if (exitCode === 0) return { kind: "valid" };
  return { kind: "invalid", diagnostic: stderr.trim() || `Bash syntax check exited ${exitCode ?? "without a status"}.` };
}

interface ProcessResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: "spawn" | "timeout" | "cancelled";
  readonly message?: string;
}

function runProcess(
  command: string,
  args: readonly string[],
  options: SpawnOptions & { input?: string; timeoutMs?: number; signal?: AbortSignal },
): Promise<ProcessResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ exitCode: null, stdout: "", stderr: "", error: "cancelled", message: "Command checking was cancelled. Nothing ran." });
      return;
    }
    let child;
    try {
      child = spawn(command, args, { ...options, stdio: ["pipe", "pipe", "pipe"] });
    } catch (error) {
      resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        error: "spawn",
        message: error instanceof Error ? error.message : "Checker failed to start.",
      });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: ProcessResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({
        exitCode: null,
        stdout,
        stderr,
        error: "timeout",
        message: "Command checking timed out. Nothing ran.",
      });
    }, options.timeoutMs ?? CHECK_TIMEOUT_MS);
    const onAbort = () => {
      child.kill("SIGKILL");
      finish({
        exitCode: null,
        stdout,
        stderr,
        error: "cancelled",
        message: "Command checking was cancelled. Nothing ran.",
      });
    };
    options.signal?.addEventListener("abort", onAbort, { once: true });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ exitCode: null, stdout, stderr, error: "spawn", message: error.message });
    });
    child.on("close", (code) => {
      finish({ exitCode: code, stdout, stderr });
    });
    if (options.input !== undefined) child.stdin?.end(options.input);
    else child.stdin?.end();
  });
}

async function checkBash(script: string, shellPath: string, signal?: AbortSignal): Promise<CheckResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: "C" };
  delete env.BASH_ENV;
  const result = await runProcess(shellPath, ["--noprofile", "--norc", "-n"], { env, input: script, signal });
  if (result.error) {
    return { kind: "host-error", diagnostic: result.message ?? "Bash syntax checker failed. Nothing ran." };
  }
  return interpretBashCheck(result.exitCode, result.stderr);
}

async function checkPowerShell(script: string, engine: string, signal?: AbortSignal): Promise<CheckResult> {
  if (POWERSHELL_PARSE_HELPER.includes(script)) {
    return { kind: "host-error", diagnostic: "PowerShell checker refused to embed the command. Nothing ran." };
  }
  const env = { ...process.env, PI_RIGHT_SHELL_PARSE_INPUT: script };
  const result = await runProcess(
    engine,
    ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_PARSE_HELPER],
    { env, signal },
  );
  if (result.error) {
    return { kind: "host-error", diagnostic: result.message ?? "PowerShell parser failed. Nothing ran." };
  }
  if (result.exitCode === 0) return { kind: "valid" };
  const diagnostic = (result.stdout || result.stderr).trim() || `PowerShell parser exited ${result.exitCode ?? "without a status"}.`;
  if (result.exitCode === 2) return { kind: "host-error", diagnostic: `${diagnostic} Nothing ran.` };
  return { kind: "invalid", diagnostic };
}

/**
 * Syntax-check the effective script. A failed checker, an unsupported shell, or
 * an invalid configured prefix is a host error: nothing runs and nothing is sent
 * for repair. The prefix is not rewritten.
 */
export async function checkCommand(request: CheckRequest): Promise<CheckResult> {
  if (request.signal?.aborted) {
    return { kind: "host-error", diagnostic: "Command checking was cancelled. Nothing ran." };
  }
  if (request.shell === "bash") {
    let shellPath = request.shellPath;
    if (!shellPath) {
      try {
        shellPath = getShellConfig().shell;
      } catch (error) {
        return {
          kind: "host-error",
          diagnostic: `${error instanceof Error ? error.message : "Bash is unavailable."} Nothing ran.`,
        };
      }
    }
    if (!bashDialect(shellPath)) {
      return {
        kind: "host-error",
        diagnostic: `Shell ${shellPath} is not Bash. The command was not checked with another dialect, and nothing ran.`,
      };
    }
    if (request.commandPrefix) {
      const prefix = await checkBash(request.commandPrefix, shellPath, request.signal);
      if (prefix.kind === "host-error") return prefix;
      if (prefix.kind === "invalid") {
        return {
          kind: "host-error",
          diagnostic: `The configured Bash prefix is invalid (${prefix.diagnostic}). It was not rewritten, and nothing ran.`,
        };
      }
    }
    return checkBash(effectiveScript(request.command, request.commandPrefix), shellPath, request.signal);
  }

  const engine = request.powershellPath ?? (await findOnPath(["pwsh", "pwsh.exe", "powershell", "powershell.exe"]));
  if (!engine) {
    return { kind: "host-error", diagnostic: "PowerShell parser is unavailable. Nothing ran." };
  }
  if (!powershellDialect(engine)) {
    return {
      kind: "host-error",
      diagnostic: `Shell ${engine} is not PowerShell. The command was not checked with another dialect, and nothing ran.`,
    };
  }
  return checkPowerShell(effectiveScript(request.command, request.commandPrefix), engine, request.signal);
}
