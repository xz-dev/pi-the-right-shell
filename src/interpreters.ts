import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Invocation {
  argv: string[];
  stdin: string;
}

export interface CheckedSyntaxOptions {
  cwd: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type CheckedSyntaxResult =
  | { kind: "valid" | "none" }
  | { kind: "invalid" | "error"; diagnostic: string };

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
const SYNTAX_ERROR = "PI_THE_RIGHT_SHELL_SYNTAX_ERROR:";
const POWERSHELL_OK = "PI_THE_RIGHT_SHELL_PARSE_OK";
const POWERSHELL_ERRORS = "PI_THE_RIGHT_SHELL_PARSE_ERRORS:";
const HEREDOC_EOF_WARNING = /warning: here-document at line \d+ delimited by end-of-file/;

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

const PYTHON_HELPER = [
  "import sys",
  "try:",
  "    data = sys.stdin.buffer.read() if hasattr(sys.stdin, \"buffer\") else sys.stdin.read()",
  "    if isinstance(data, bytes):",
  "        text = data.decode(\"utf-8\")",
  "    else:",
  "        text = data",
  "    compile(text, \"<shell>\", \"exec\")",
  "except (SyntaxError, ValueError) as error:",
  `    sys.stderr.write("${SYNTAX_ERROR}" + str(error).replace("\\n", " ") + "\\n")`,
  "    raise SystemExit(2)",
  "",
].join("\n");

const LUA_HELPER = 'local compile=(loadstring or load); ' +
  'local chunk,err=compile(io.read("*a"),"stdin"); ' +
  `if not chunk then io.stderr:write("${SYNTAX_ERROR}"..tostring(err).."\\n"); os.exit(2) end`;

const RSCRIPT_HELPER = 'source <- paste(readLines("stdin", warn=FALSE), collapse="\\n"); ' +
  'tryCatch(invisible(parse(text=source)), error=function(e) {' +
  `cat("${SYNTAX_ERROR}", conditionMessage(e), "\\n", file=stderr(), sep=""); q(status=2, save="no")})`;

const JULIA_HELPER = [
  "source = read(stdin, String)",
  "function syntax_error_node(node)",
  "    if node isa Expr",
  "        if node.head === :error || node.head === :incomplete",
  "            return true",
  "        end",
  "        return any(syntax_error_node, node.args)",
  "    end",
  "    return false",
  "end",
  "parsed = try",
  "    Meta.parseall(source)",
  "catch error",
  "    if error isa Meta.ParseError",
  `        print(stderr, "${SYNTAX_ERROR}", sprint(showerror, error), "\\n")`,
  "        exit(2)",
  "    end",
  "    rethrow()",
  "end",
  "if syntax_error_node(parsed)",
  `    print(stderr, "${SYNTAX_ERROR}invalid or incomplete Julia syntax\\n")`,
  "    exit(2)",
  "end",
  "",
].join("\n");

const ELIXIR_HELPER = 'try do\n' +
  '  Code.string_to_quoted!(IO.read(:stdio, :all))\n' +
  'rescue\n' +
  '  error in [SyntaxError, TokenMissingError] ->\n' +
  `    IO.puts(:stderr, "${SYNTAX_ERROR}" <> Exception.message(error))\n` +
  '    System.halt(2)\n' +
  'end';

const ELIXIR_EVAL = "Code.eval_string(IO.read(:stdio, :all))";

function phpSource(command: string): string {
  return `<?php\n${command}`;
}

function validateArgv(argv: string[]): void {
  if (!Array.isArray(argv) || argv.length === 0 || typeof argv[0] !== "string" || argv[0].trim() === "") {
    throw new Error("shell argv must be a nonempty array whose first element is a nonblank executable");
  }
  if (argv.some((argument) => typeof argument !== "string")) {
    throw new Error("shell argv must contain only string arguments");
  }
  if (argv.some((argument) => argument.includes("\0"))) {
    throw new Error("shell argv arguments must not contain NUL");
  }
}

function validateShell(shell: string): void {
  if (typeof shell !== "string" || shell.trim() === "") throw new Error("shell must be a nonblank executable or argv array");
  if (shell.includes("\0")) throw new Error("shell executable must not contain NUL");
}

function stdinInvocation(argv: string[], stdin: string): Invocation {
  return { argv, stdin };
}

export function invocation(shell: string | string[], command: string): Invocation {
  if (Array.isArray(shell)) {
    validateArgv(shell);
    return { argv: [...shell], stdin: command };
  }
  validateShell(shell);
  switch (shell) {
    case "bash": return stdinInvocation(["bash", "--noprofile", "--norc"], command);
    case "sh": return stdinInvocation(["sh"], command);
    case "dash": return stdinInvocation(["dash"], command);
    case "ash": return stdinInvocation(["ash"], command);
    case "zsh": return stdinInvocation(["zsh", "-f"], command);
    case "fish": return stdinInvocation(["fish", "--no-config"], command);
    case "ksh":
    case "ksh93":
    case "mksh": return stdinInvocation([shell], command);
    case "powershell":
    case "pwsh": return stdinInvocation([shell, "-NoProfile", "-NonInteractive", "-Command", "-"], command);
    case "python":
    case "python3":
    case "pypy":
    case "pypy3": return stdinInvocation([shell, "-"], command);
    case "node":
    case "nodejs": return stdinInvocation([shell, "-"], command);
    case "php": return stdinInvocation(["php"], phpSource(command));
    case "ruby": return stdinInvocation(["ruby", "-"], command);
    case "lua":
    case "lua5.1":
    case "lua5.2":
    case "lua5.3":
    case "lua5.4":
    case "luajit": return stdinInvocation([shell, "-"], command);
    case "Rscript": return stdinInvocation(["Rscript", "--vanilla", "-"], command);
    case "julia": return stdinInvocation(["julia", "--startup-file=no"], command);
    case "elixir": return stdinInvocation(["elixir", "--no-start", "-e", ELIXIR_EVAL], command);
    case "nu": return { argv: ["nu", "-c", command], stdin: "" };
    case "bun": return stdinInvocation(["bun", "-"], command);
    case "deno": return stdinInvocation(["deno", "run", "-"], command);
    case "perl": return stdinInvocation(["perl"], command);
    case "tclsh": return stdinInvocation(["tclsh"], command);
    case "awk":
    case "gawk": return { argv: [shell, "--", command], stdin: "" };
    case "jq": return { argv: ["jq", "--null-input", "--", command], stdin: "" };
    case "sqlite3": return stdinInvocation(["sqlite3", ":memory:"], command);
    case "cmd": return { argv: ["cmd", "/D", "/Q", "/C", command], stdin: "" };
    default: return stdinInvocation([shell], command);
  }
}

export async function checkedSyntax(
  shell: string | string[],
  command: string,
  options: CheckedSyntaxOptions,
): Promise<CheckedSyntaxResult> {
  if (Array.isArray(shell)) return { kind: "none" };
  const checker = Object.prototype.hasOwnProperty.call(CHECKERS, shell) ? CHECKERS[shell] : undefined;
  if (!checker) return { kind: "none" };
  throwIfAborted(options.signal);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { kind: "error", diagnostic: "Syntax checker timeoutMs must be a positive finite number." };
  }
  return checker(command, options, timeoutMs);
}

type Checker = (command: string, options: CheckedSyntaxOptions, timeoutMs: number) => Promise<CheckedSyntaxResult>;

const CHECKERS: Record<string, Checker> = {
  bash: (command, options, timeoutMs) => checkShell("Bash", "bash", ["--noprofile", "--norc", "-n"], true, command, options, timeoutMs),
  sh: (command, options, timeoutMs) => checkShell("sh", "sh", ["-n"], false, command, options, timeoutMs),
  dash: (command, options, timeoutMs) => checkShell("dash", "dash", ["-n"], false, command, options, timeoutMs),
  ash: (command, options, timeoutMs) => checkShell("ash", "ash", ["-n"], false, command, options, timeoutMs),
  zsh: (command, options, timeoutMs) => checkShell("zsh", "zsh", ["-f", "-n"], false, command, options, timeoutMs),
  fish: (command, options, timeoutMs) => checkShell("fish", "fish", ["--no-config", "--no-execute"], false, command, options, timeoutMs),
  ksh: (command, options, timeoutMs) => checkShell("ksh", "ksh", ["-n"], false, command, options, timeoutMs),
  ksh93: (command, options, timeoutMs) => checkShell("ksh93", "ksh93", ["-n"], false, command, options, timeoutMs),
  mksh: (command, options, timeoutMs) => checkShell("mksh", "mksh", ["-n"], false, command, options, timeoutMs),
  powershell: (command, options, timeoutMs) => checkPowerShell("powershell", command, options, timeoutMs),
  pwsh: (command, options, timeoutMs) => checkPowerShell("pwsh", command, options, timeoutMs),
  python: (command, options, timeoutMs) => checkMarked("Python", "python", ["-c", PYTHON_HELPER], command, options, timeoutMs),
  python3: (command, options, timeoutMs) => checkMarked("Python", "python3", ["-c", PYTHON_HELPER], command, options, timeoutMs),
  pypy: (command, options, timeoutMs) => checkMarked("PyPy", "pypy", ["-c", PYTHON_HELPER], command, options, timeoutMs),
  pypy3: (command, options, timeoutMs) => checkMarked("PyPy", "pypy3", ["-c", PYTHON_HELPER], command, options, timeoutMs),
  node: (command, options, timeoutMs) => checkNode("node", command, options, timeoutMs),
  nodejs: (command, options, timeoutMs) => checkNode("nodejs", command, options, timeoutMs),
  php: checkPhp,
  ruby: (command, options, timeoutMs) => checkRuby(command, options, timeoutMs),
  lua: (command, options, timeoutMs) => checkMarked("Lua", "lua", ["-e", LUA_HELPER], command, options, timeoutMs),
  "lua5.1": (command, options, timeoutMs) => checkMarked("Lua", "lua5.1", ["-e", LUA_HELPER], command, options, timeoutMs),
  "lua5.2": (command, options, timeoutMs) => checkMarked("Lua", "lua5.2", ["-e", LUA_HELPER], command, options, timeoutMs),
  "lua5.3": (command, options, timeoutMs) => checkMarked("Lua", "lua5.3", ["-e", LUA_HELPER], command, options, timeoutMs),
  "lua5.4": (command, options, timeoutMs) => checkMarked("Lua", "lua5.4", ["-e", LUA_HELPER], command, options, timeoutMs),
  luajit: (command, options, timeoutMs) => checkMarked("LuaJIT", "luajit", ["-e", LUA_HELPER], command, options, timeoutMs),
  Rscript: (command, options, timeoutMs) => checkMarked("R", "Rscript", ["--vanilla", "-e", RSCRIPT_HELPER], command, options, timeoutMs),
  julia: (command, options, timeoutMs) => checkMarked("Julia", "julia", ["--startup-file=no", "-e", JULIA_HELPER], command, options, timeoutMs),
  elixir: (command, options, timeoutMs) => checkMarked("Elixir", "elixir", ["--no-start", "-e", ELIXIR_HELPER], command, options, timeoutMs),
};

async function checkShell(
  label: string,
  executable: string,
  args: string[],
  bashHeredocWarning: boolean,
  command: string,
  options: CheckedSyntaxOptions,
  timeoutMs: number,
): Promise<CheckedSyntaxResult> {
  const result = await runChecker(label, executable, args, command, options, timeoutMs);
  if ("kind" in result) return result;
  const stderr = result.stderr.trim();
  if (result.code === 0) {
    if (bashHeredocWarning && HEREDOC_EOF_WARNING.test(result.stderr)) {
      return invalid(label, stderr);
    }
    return { kind: "valid" };
  }
  if (!stderr || isCheckerUsageFailure(stderr)) return checkerFailed(label, result);
  return invalid(label, stderr);
}

async function checkPowerShell(
  executable: string,
  command: string,
  options: CheckedSyntaxOptions,
  timeoutMs: number,
): Promise<CheckedSyntaxResult> {
  const result = await runChecker("PowerShell", executable,
    ["-NoProfile", "-NonInteractive", "-Command", POWERSHELL_HELPER], command, options, timeoutMs);
  if ("kind" in result) return result;
  if (result.code === 0 && result.stdout.trim() === POWERSHELL_OK) return { kind: "valid" };
  if (result.code === 2) {
    const diagnostic = parsePowerShellDiagnostic(result.stdout);
    if (diagnostic) return { kind: "invalid", diagnostic };
  }
  return checkerFailed("PowerShell", result);
}

async function checkMarked(
  label: string,
  executable: string,
  args: string[],
  command: string,
  options: CheckedSyntaxOptions,
  timeoutMs: number,
): Promise<CheckedSyntaxResult> {
  const result = await runChecker(label, executable, args, command, options, timeoutMs);
  if ("kind" in result) return result;
  if (result.code === 0) return { kind: "valid" };
  const line = result.stderr.split(/\r?\n/).find((item) => item.startsWith(SYNTAX_ERROR));
  if (result.code === 2 && line) {
    return invalid(label, line.slice(SYNTAX_ERROR.length).trim() || "invalid syntax");
  }
  return checkerFailed(label, result);
}

async function checkNode(
  executable: string,
  command: string,
  options: CheckedSyntaxOptions,
  timeoutMs: number,
): Promise<CheckedSyntaxResult> {
  const result = await runChecker("Node.js", executable, ["--check", "-"], command, options, timeoutMs);
  if ("kind" in result) return result;
  if (result.code === 0) return { kind: "valid" };
  if (/SyntaxError/.test(result.stderr)) return invalid("Node.js", result.stderr.trim());
  return checkerFailed("Node.js", result);
}

async function checkPhp(command: string, options: CheckedSyntaxOptions, timeoutMs: number): Promise<CheckedSyntaxResult> {
  const directory = await mkdtemp(join(tmpdir(), "pi-the-right-shell-php-"));
  const file = join(directory, "snippet.php");
  try {
    await writeFile(file, phpSource(command), "utf8");
    const result = await runChecker("PHP", "php", ["-l", file], "", options, timeoutMs);
    if ("kind" in result) return result;
    if (result.code === 0) return { kind: "valid" };
    const detail = `${result.stderr.trim()}\n${result.stdout.trim()}`.trim();
    if (/(?:parse|syntax) error/i.test(detail)) return invalid("PHP", detail);
    return checkerFailed("PHP", result);
  } catch (error) {
    if (options.signal?.aborted || (error instanceof Error && error.name === "AbortError")) throw error;
    return {
      kind: "error",
      diagnostic: boundDiagnostic(`PHP syntax checker failed: ${error instanceof Error ? error.message : String(error)}`),
    };
  } finally {
    await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

async function checkRuby(command: string, options: CheckedSyntaxOptions, timeoutMs: number): Promise<CheckedSyntaxResult> {
  const result = await runChecker("Ruby", "ruby", ["--disable-gems", "-c", "-"], command, options, timeoutMs);
  if ("kind" in result) return result;
  if (result.code === 0) return { kind: "valid" };
  if (/syntax errors?|SyntaxError/i.test(result.stderr)) return invalid("Ruby", result.stderr.trim());
  return checkerFailed("Ruby", result);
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

async function runChecker(
  label: string,
  executable: string,
  args: string[],
  input: string,
  options: CheckedSyntaxOptions,
  timeoutMs: number,
): Promise<ProcessOutcome | CheckedSyntaxResult> {
  const result = await runProcess(executable, args, input, options, timeoutMs);
  if (result.timedOut) return { kind: "error", diagnostic: `${label} syntax checker timed out after ${timeoutMs} ms.` };
  if (result.spawnError) return { kind: "error", diagnostic: `${label} syntax checker failed to start: ${result.spawnError.message}` };
  if (result.code === null) {
    return { kind: "error", diagnostic: `${label} syntax checker terminated by signal ${result.signal ?? "unknown"}.` };
  }
  return result;
}

async function runProcess(
  file: string,
  args: string[],
  input: string,
  options: CheckedSyntaxOptions,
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
  const env: NodeJS.ProcessEnv = { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
  for (const key of Object.keys(env)) {
    if (["BASH_ENV", "ENV", "ZDOTDIR", "NODE_OPTIONS", "RUBYOPT", "PYTHONSTARTUP"].includes(key) || key.startsWith("LUA_INIT")) {
      delete env[key];
    }
  }
  return env;
}

function isCheckerUsageFailure(stderr: string): boolean {
  return /illegal option|invalid option|unrecognized option|unknown option|usage:/i.test(stderr) &&
    !/syntax|unexpected|missing|unclosed|unterminated/i.test(stderr);
}

function invalid(label: string, detail: string): CheckedSyntaxResult {
  return { kind: "invalid", diagnostic: boundDiagnostic(`${label} syntax error:\n${detail}`) };
}

function checkerFailed(label: string, result: ProcessOutcome): CheckedSyntaxResult {
  const detail = (result.stderr.trim() || result.stdout.trim()).slice(0, MAX_DIAGNOSTIC_CHARS);
  return {
    kind: "error",
    diagnostic: boundDiagnostic(`${label} syntax checker failed (status ${result.code}).${detail ? `\n${detail}` : ""}`),
  };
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

function boundDiagnostic(diagnostic: string): string {
  return diagnostic.length <= MAX_DIAGNOSTIC_CHARS ? diagnostic : `${diagnostic.slice(0, MAX_DIAGNOSTIC_CHARS)}…`;
}
