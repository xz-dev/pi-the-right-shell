import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { checkCommand, interpretBashCheck, POWERSHELL_PARSE_HELPER } from "../src/preflight.ts";

const pwsh = `${process.env.HOME}/.local/powershell`;
process.env.PATH = `${pwsh}:${process.env.PATH ?? ""}`;

test("bash -n accepts a valid command and does not treat an unrelated warning as invalid", () => {
  assert.equal(interpretBashCheck(0, "").kind, "valid");
  assert.equal(interpretBashCheck(0, "bash: warning: setlocale: LC_ALL: cannot change locale (zz)\n").kind, "valid");
  assert.equal(interpretBashCheck(2, "bash: line 1: unexpected EOF while looking for matching `\"'\n").kind, "invalid");
  assert.equal(
    interpretBashCheck(0, "bash: line 2: warning: here-document at line 1 delimited by end-of-file (wanted `EOF')\n").kind,
    "invalid",
  );
});

test("bash checker does not execute a leading write, including an unterminated here-document", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "right-shell-check-"));
  const sentinel = join(cwd, "sentinel");
  const envScript = join(cwd, "startup.sh");
  await writeFile(envScript, `echo startup > ${JSON.stringify(sentinel)}\n`);
  const previous = process.env.BASH_ENV;
  process.env.BASH_ENV = envScript;
  try {
    const valid = await checkCommand({ shell: "bash", command: "printf ok", shellPath: "/bin/bash" });
    assert.equal(valid.kind, "valid");
    const quote = await checkCommand({
      shell: "bash",
      command: `printf sentinel > ${JSON.stringify(sentinel)}\necho "unterminated`,
      shellPath: "/bin/bash",
    });
    assert.equal(quote.kind, "invalid");
    const here = await checkCommand({
      shell: "bash",
      command: `printf sentinel > ${JSON.stringify(sentinel)}\ncat <<EOF\nhello`,
      shellPath: "/bin/bash",
    });
    assert.equal(here.kind, "invalid");
    if (here.kind === "invalid") assert.match(here.diagnostic, /here-document/);
    await assert.rejects(stat(sentinel));
  } finally {
    if (previous === undefined) delete process.env.BASH_ENV;
    else process.env.BASH_ENV = previous;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("a custom shell and a broken checker are host errors, not repair requests", async () => {
  const zsh = await checkCommand({ shell: "bash", command: "echo hi", shellPath: "/bin/false" });
  assert.equal(zsh.kind, "host-error");
  if (zsh.kind === "host-error") assert.match(zsh.diagnostic, /not Bash/);
  const missing = await checkCommand({ shell: "bash", command: "echo hi", shellPath: "/no/such/bash" });
  assert.equal(missing.kind, "host-error");
  const controller = new AbortController();
  controller.abort();
  const cancelled = await checkCommand({ shell: "bash", command: "echo hi", shellPath: "/bin/bash", signal: controller.signal });
  assert.equal(cancelled.kind, "host-error");
  if (cancelled.kind === "host-error") assert.match(cancelled.diagnostic, /cancelled/);
  const prefix = await checkCommand({
    shell: "bash",
    command: "echo hi",
    commandPrefix: "echo \"unterminated",
    shellPath: "/bin/bash",
  });
  assert.equal(prefix.kind, "host-error");
  if (prefix.kind === "host-error") assert.match(prefix.diagnostic, /prefix/);
});

test("PowerShell parser receives the command as data", async () => {
  const engine = join(pwsh, "pwsh");
  try {
    await stat(engine);
  } catch {
    return;
  }
  const sentinel = join(tmpdir(), `right-shell-ps-${process.pid}`);
  const unicode = "Write-Output 'héllo \"quoted\"'";
  const valid = await checkCommand({ shell: "powershell", command: unicode, powershellPath: engine });
  assert.equal(valid.kind, "valid");
  assert.equal(POWERSHELL_PARSE_HELPER.includes(unicode), false);
  const pipeline = await checkCommand({ shell: "powershell", command: "Get-ChildItem |", powershellPath: engine });
  assert.equal(pipeline.kind, "invalid");
  const unclosed = await checkCommand({
    shell: "powershell",
    command: `Set-Content ${JSON.stringify(sentinel)} 'x'\nWrite-Output "unterminated`,
    powershellPath: engine,
  });
  assert.equal(unclosed.kind, "invalid");
  await assert.rejects(readFile(sentinel, "utf8"));
  const missing = await checkCommand({ shell: "powershell", command: "Get-ChildItem", powershellPath: "/bin/bash" });
  assert.equal(missing.kind, "host-error");
});
