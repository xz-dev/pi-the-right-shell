import { ChildProcess, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import test from "node:test";
import { join } from "node:path";
import { preflight } from "../src/preflight.ts";
import { isolateHome, workspace } from "./host.ts";

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function powerShellQuote(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function executable(cwd: string, name: string, text: string) {
  const path = join(cwd, name);
  writeFileSync(path, text, { mode: 0o755 });
  return path;
}

function onPath(name: string) {
  const result = spawnSync(process.platform === "win32" ? "where" : "which", [name], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split(/\r?\n/)[0] : undefined;
}

const realBash = existsSync("/bin/bash") ? "/bin/bash" : onPath("bash");
const realPowerShell = process.env.PWSH || onPath(process.platform === "win32" ? "pwsh.exe" : "pwsh") ||
  onPath(process.platform === "win32" ? "powershell.exe" : "powershell");

test("bash valid command passes no-exec checking without running a sentinel write", async (t) => {
  const cwd = workspace(t);
  const sentinel = join(cwd, "valid-sentinel");
  const result = await preflight("bash", `printf checked >${shellQuote(sentinel)}\necho valid`, { cwd });
  assert.deepEqual(result, { kind: "valid" });
  assert.equal(existsSync(sentinel), false);
});

test("bash late unmatched quote invalidates the whole script and runs no preceding line", async (t) => {
  const cwd = workspace(t);
  const sentinel = join(cwd, "quote-sentinel");
  const result = await preflight("bash", `printf ran >${shellQuote(sentinel)}\necho "unterminated`, { cwd });
  assert.equal(result.kind, "invalid");
  assert.match(result.kind === "invalid" ? result.diagnostic : "", /unexpected EOF|matching/);
  assert.equal(existsSync(sentinel), false);
});

test("bash missing here-document terminator is invalid even when the checker exits zero", async (t) => {
  const cwd = workspace(t);
  const sentinel = join(cwd, "heredoc-sentinel");
  const result = await preflight("bash", `printf ran >${shellQuote(sentinel)}\ncat <<EOF\nhello`, { cwd });
  assert.equal(result.kind, "invalid");
  assert.match(result.kind === "invalid" ? result.diagnostic : "", /here-document.*end-of-file/);
  assert.equal(existsSync(sentinel), false);
});

test("bash unrelated checker warnings do not invalidate input", async (t) => {
  if (!realBash) return t.skip("bash is unavailable");
  const cwd = workspace(t);
  const shell = executable(cwd, "warning-bash", `#!/bin/sh
if [ "$1" = "--version" ]; then
  exec ${shellQuote(realBash)} --version
fi
echo 'warning: unrelated checker warning' >&2
exec ${shellQuote(realBash)} "$@"
`);
  const result = await preflight("bash", "echo valid", { cwd, shellPath: shell });
  assert.deepEqual(result, { kind: "valid" });
});

test("bash checking removes BASH_ENV so startup input cannot execute", async (t) => {
  const cwd = workspace(t);
  const sentinel = join(cwd, "bash-env-sentinel");
  const startup = join(cwd, "startup-env");
  writeFileSync(startup, `printf startup-ran >${shellQuote(sentinel)}\n`);
  const previous = process.env.BASH_ENV;
  process.env.BASH_ENV = startup;
  try {
    const result = await preflight("bash", "echo valid", { cwd });
    assert.deepEqual(result, { kind: "valid" });
  } finally {
    if (previous === undefined) delete process.env.BASH_ENV;
    else process.env.BASH_ENV = previous;
  }
  assert.equal(existsSync(sentinel), false);
});

test("bash prefix failures are host setup errors while command syntax failures stay invalid", async (t) => {
  const cwd = workspace(t);
  const prefixFailure = await preflight("bash", "echo command", { cwd, prefix: "if true; then" });
  assert.equal(prefixFailure.kind, "error");
  assert.match(prefixFailure.kind === "error" ? prefixFailure.diagnostic : "", /prefix|host setup/);

  const commandFailure = await preflight("bash", 'echo "unterminated', { cwd, prefix: "export CHECK_PREFIX=1" });
  assert.equal(commandFailure.kind, "invalid");
  assert.match(commandFailure.kind === "invalid" ? commandFailure.diagnostic : "", /unexpected EOF|matching/);

  const bothValid = await preflight("bash", 'printf "%s" "$CHECK_PREFIX"', { cwd, prefix: "export CHECK_PREFIX=1" });
  assert.deepEqual(bothValid, { kind: "valid" });
});

test("PowerShell parser accepts Unicode and embedded quotes as data without executing them", async (t) => {
  if (!realPowerShell) return t.skip("PowerShell is unavailable; set PWSH to a supported engine");
  const cwd = workspace(t);
  isolateHome(t);
  const sentinel = join(cwd, "powershell-sentinel");
  const command =
    "Write-Output 'héllo 世界 🚀 \"embedded\" and ''single'''; " +
    `New-Item -Path ${powerShellQuote(sentinel)} -ItemType File`;
  const result = await preflight("powershell", command, { cwd, shellPath: realPowerShell });
  assert.deepEqual(result, { kind: "valid" });
  assert.equal(existsSync(sentinel), false);
});

test("PowerShell parser reports an incomplete pipeline and an unclosed string", async (t) => {
  if (!realPowerShell) return t.skip("PowerShell is unavailable; set PWSH to a supported engine");
  const cwd = workspace(t);
  isolateHome(t);
  const incomplete = await preflight("powershell", "Get-ChildItem |", { cwd, shellPath: realPowerShell });
  assert.equal(incomplete.kind, "invalid");
  assert.match(incomplete.kind === "invalid" ? incomplete.diagnostic : "", /empty pipe|pipeline/i);

  const unclosed = await preflight("powershell", 'Write-Output "unclosed', { cwd, shellPath: realPowerShell });
  assert.equal(unclosed.kind, "invalid");
  assert.match(unclosed.kind === "invalid" ? unclosed.diagnostic : "", /string|terminator/i);
});

test("bash unsupported dialects and startup failures are checker errors, not command defects", async (t) => {
  const cwd = workspace(t);
  const sentinel = join(cwd, "unchecked-bash-sentinel");
  const command = `printf unchecked >${shellQuote(sentinel)}`;
  const unsupported = executable(cwd, "not-bash", "#!/bin/sh\nexit 0\n");

  const dialect = await preflight("bash", command, { cwd, shellPath: unsupported });
  assert.equal(dialect.kind, "error");
  assert.match(dialect.kind === "error" ? dialect.diagnostic : "", /unsupported|expected GNU bash/i);

  const missing = await preflight("bash", command, { cwd, shellPath: join(cwd, "missing-bash") });
  assert.equal(missing.kind, "error");
  assert.match(missing.kind === "error" ? missing.diagnostic : "", /not found/);
  assert.equal(existsSync(sentinel), false);
});

test("a late timeout cannot override a completed Bash probe or skip syntax checking", async t => {
  if (!realBash) return t.skip("bash is unavailable");
  const cwd = workspace(t);
  // The OS can accept a signal for an exited child before Node delivers its exit status.
  const kill = t.mock.method(ChildProcess.prototype, "kill", () => true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const pending = preflight("bash", "echo '", { cwd, shellPath: realBash, timeoutMs: 100 });
  t.mock.timers.tick(100);
  assert.equal(kill.mock.callCount(), 1);
  assert.equal((await pending).kind, "invalid");
});

test("a stuck Bash version probe times out without starting the parser", async t => {
  const cwd = workspace(t);
  const shellPath = executable(cwd, "stuck-probe", `#!/bin/sh
if [ "$1" = "--version" ]; then exec sleep 5; fi
touch parsed
`);
  const result = await preflight("bash", "true", { cwd, shellPath, timeoutMs: 60 });
  assert.equal(result.kind, "error");
  assert.match(result.diagnostic, /dialect probe timed out/);
  assert.equal(existsSync(join(cwd, "parsed")), false);
});

test("bash checker timeout and cancellation are separate from invalid syntax", async (t) => {
  const cwd = workspace(t);
  const shell = executable(cwd, "hanging-bash", `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo 'GNU bash, version 5.0(1)-release'
  exit 0
fi
while :; do :; done
`);
  const timed = await preflight("bash", "echo valid", { cwd, shellPath: shell, timeoutMs: 60 });
  assert.equal(timed.kind, "error");
  assert.match(timed.kind === "error" ? timed.diagnostic : "", /timed out/);

  const controller = new AbortController();
  const running = preflight("bash", "echo valid", { cwd, shellPath: shell, signal: controller.signal });
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(running, (error) => {
    assert.equal((error as Error).name, "AbortError");
    return true;
  });
});

test("PowerShell unsupported engines, startup failure and timeout are checker errors", async (t) => {
  if (!realBash) return t.skip("bash is unavailable as a non-PowerShell fixture");
  const cwd = workspace(t);
  const sentinel = join(cwd, "unchecked-powershell-sentinel");
  const command = `New-Item -Path ${powerShellQuote(sentinel)} -ItemType File`;

  const dialect = await preflight("powershell", command, { cwd, shellPath: realBash });
  assert.equal(dialect.kind, "error");
  assert.match(dialect.kind === "error" ? dialect.diagnostic : "", /failed|unsupported/i);

  const missing = await preflight("powershell", command, { cwd, shellPath: join(cwd, "missing-pwsh") });
  assert.equal(missing.kind, "error");
  assert.match(missing.kind === "error" ? missing.diagnostic : "", /not found/);

  const hanging = executable(cwd, "hanging-pwsh", "#!/bin/sh\nwhile :; do :; done\n");
  const timed = await preflight("powershell", command, { cwd, shellPath: hanging, timeoutMs: 60 });
  assert.equal(timed.kind, "error");
  assert.match(timed.kind === "error" ? timed.diagnostic : "", /timed out/);
  assert.equal(existsSync(sentinel), false);
});
