import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import { delimiter, join } from "node:path";
import { checkedSyntax, invocation } from "../src/interpreters.ts";
import { isolateHome, workspace } from "./host.ts";

const CHECKED_SELECTORS = [
  "bash", "sh", "dash", "ash", "zsh", "fish", "ksh", "ksh93", "mksh",
  "powershell", "pwsh",
  "python", "python3", "pypy", "pypy3",
  "node", "nodejs", "php", "ruby",
  "lua", "lua5.1", "lua5.2", "lua5.3", "lua5.4", "luajit",
  "Rscript", "julia", "elixir",
];
const EXECUTION_ONLY_SELECTORS = ["nu", "bun", "deno", "perl", "tclsh", "awk", "gawk", "jq", "sqlite3", "cmd"];
const SYNTAX_ERROR = "PI_THE_RIGHT_SHELL_SYNTAX_ERROR:";
const POWERSHELL_OK = "PI_THE_RIGHT_SHELL_PARSE_OK";
const POWERSHELL_ERRORS = "PI_THE_RIGHT_SHELL_PARSE_ERRORS:";

function shellQuote(value: string) {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function powerShellQuote(value: string) {
  return `'${value.replace(/'/g, "''")}'`;
}

function onPath(name: string) {
  const result = spawnSync(process.platform === "win32" ? "where" : "which", [name], { encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim().split(/\r?\n/)[0] : undefined;
}

function fixtureKind(name: string) {
  if (name === "powershell" || name === "pwsh") return "powershell";
  if (name === "node" || name === "nodejs") return "node";
  if (name === "php") return "php";
  if (name === "ruby") return "ruby";
  if (/^(?:python|pypy|lua|luajit|Rscript|julia|elixir)/.test(name)) return "marker";
  return "shell";
}

function writeFixture(bin: string, capture: string, name: string) {
  const kind = fixtureKind(name);
  let invalidBehavior: string;
  if (kind === "powershell") {
    invalidBehavior = `printf '%s\\n' '${POWERSHELL_ERRORS}[{"message":"fixture invalid","line":1,"column":1}]'\nexit 2`;
  } else if (kind === "marker") {
    invalidBehavior = `printf '%s\\n' '${SYNTAX_ERROR}fixture invalid' >&2\nexit 2`;
  } else if (kind === "node") {
    invalidBehavior = "printf '%s\\n' 'SyntaxError: fixture invalid' >&2\nexit 1";
  } else if (kind === "ruby") {
    invalidBehavior = "printf '%s\\n' 'ruby: -:1: syntax error, fixture invalid' >&2\nexit 1";
  } else if (kind === "php") {
    invalidBehavior = "printf '%s\\n' 'PHP Parse error: syntax error, fixture invalid in snippet.php on line 2' >&2\nexit 255";
  } else {
    invalidBehavior = "printf '%s\\n' 'fixture syntax error' >&2\nexit 2";
  }
  const validOutput = kind === "powershell" ? `printf '%s\\n' '${POWERSHELL_OK}'\n` : "";
  writeFileSync(join(bin, name), `#!/bin/sh
capture=${shellQuote(join(capture, name))}
last=
: > "$capture.argv"
for argument in "$@"; do
  printf '%s\\0' "$argument" >> "$capture.argv"
  last=$argument
done
if [ -n "$last" ] && [ -f "$last" ]; then
  cat "$last" > "$capture.stdin"
else
  cat > "$capture.stdin"
fi
if grep -q FIXTURE_INVALID "$capture.stdin"; then
${invalidBehavior}
fi
${validOutput}exit 0
`, { mode: 0o755 });
}

function capturedArgs(path: string): string[] {
  const raw = readFileSync(`${path}.argv`, "utf8");
  return raw ? raw.split("\0").slice(0, -1) : [];
}

function assertCheckerArgs(name: string, args: string[]) {
  const exact: Record<string, string[]> = {
    bash: ["--noprofile", "--norc", "-n"],
    sh: ["-n"],
    dash: ["-n"],
    ash: ["-n"],
    zsh: ["-f", "-n"],
    fish: ["--no-config", "--no-execute"],
    ksh: ["-n"],
    ksh93: ["-n"],
    mksh: ["-n"],
    node: ["--check", "-"],
    nodejs: ["--check", "-"],
    ruby: ["--disable-gems", "-c", "-"],
  };
  if (exact[name]) {
    assert.deepEqual(args, exact[name], name);
    return;
  }
  if (name === "powershell" || name === "pwsh") {
    assert.deepEqual(args.slice(0, 3), ["-NoProfile", "-NonInteractive", "-Command"], name);
    assert.equal(args.length, 4, name);
    assert.match(args[3], /Parser]::ParseInput/, name);
    return;
  }
  if (name === "php") {
    assert.equal(args[0], "-l", name);
    assert.match(args[1] ?? "", /snippet\.php$/, name);
    assert.equal(args.length, 2, name);
    return;
  }
  const helperArgs: Record<string, string[]> = {
    python: ["-c"], python3: ["-c"], pypy: ["-c"], pypy3: ["-c"],
    lua: ["-e"], "lua5.1": ["-e"], "lua5.2": ["-e"], "lua5.3": ["-e"], "lua5.4": ["-e"], luajit: ["-e"],
    Rscript: ["--vanilla", "-e"],
    julia: ["--startup-file=no", "-e"],
    elixir: ["--no-start", "-e"],
  };
  const expected = helperArgs[name];
  assert.ok(expected, `no checker argv expectation for ${name}`);
  assert.deepEqual(args.slice(0, expected.length), expected, name);
  assert.equal(args.length, expected.length + 1, name);
  assert.ok(args[args.length - 1].length > 0, name);
}

const realPowerShell = process.env.PWSH || onPath("pwsh") || onPath("powershell");

function withFixturePath(t: TestContext, names: string[], run: (cwd: string) => Promise<void>) {
  const cwd = workspace(t);
  const bin = join(cwd, "bin");
  const capture = join(cwd, "capture");
  mkdirSync(bin);
  mkdirSync(capture);
  for (const name of names) writeFixture(bin, capture, name);
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
  return run(cwd).finally(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });
}

test("invocation covers the full selector matrix, literal argv and unknown executables", () => {
  const cases: Array<[string, string, string[], string]> = [
    ["bash", "echo hi", ["bash", "--noprofile", "--norc"], "echo hi"],
    ["sh", "echo hi", ["sh"], "echo hi"],
    ["dash", "echo hi", ["dash"], "echo hi"],
    ["ash", "echo hi", ["ash"], "echo hi"],
    ["zsh", "echo hi", ["zsh", "-f"], "echo hi"],
    ["fish", "echo hi", ["fish", "--no-config"], "echo hi"],
    ["ksh", "echo hi", ["ksh"], "echo hi"],
    ["ksh93", "echo hi", ["ksh93"], "echo hi"],
    ["mksh", "echo hi", ["mksh"], "echo hi"],
    ["powershell", "Write-Output 1", ["powershell", "-NoProfile", "-NonInteractive", "-Command", "-"], "Write-Output 1"],
    ["pwsh", "Write-Output 1", ["pwsh", "-NoProfile", "-NonInteractive", "-Command", "-"], "Write-Output 1"],
    ["python", "print(1)", ["python", "-"], "print(1)"],
    ["python3", "print(1)", ["python3", "-"], "print(1)"],
    ["pypy", "print(1)", ["pypy", "-"], "print(1)"],
    ["pypy3", "print(1)", ["pypy3", "-"], "print(1)"],
    ["node", "console.log(1)", ["node", "-"], "console.log(1)"],
    ["nodejs", "console.log(1)", ["nodejs", "-"], "console.log(1)"],
    ["php", "echo PHP_VERSION;", ["php"], "<?php\necho PHP_VERSION;"],
    ["ruby", "puts 1", ["ruby", "-"], "puts 1"],
    ["lua", "print(1)", ["lua", "-"], "print(1)"],
    ["lua5.1", "print(1)", ["lua5.1", "-"], "print(1)"],
    ["lua5.2", "print(1)", ["lua5.2", "-"], "print(1)"],
    ["lua5.3", "print(1)", ["lua5.3", "-"], "print(1)"],
    ["lua5.4", "print(1)", ["lua5.4", "-"], "print(1)"],
    ["luajit", "print(1)", ["luajit", "-"], "print(1)"],
    ["Rscript", "cat(1)", ["Rscript", "--vanilla", "-"], "cat(1)"],
    ["julia", "println(1)", ["julia", "--startup-file=no"], "println(1)"],
    ["elixir", "IO.puts(1)", ["elixir", "--no-start", "-e", "Code.eval_string(IO.read(:stdio, :all))"], "IO.puts(1)"],
    ["nu", "print 1", ["nu", "-c", "print 1"], ""],
    ["bun", "console.log(1)", ["bun", "-"], "console.log(1)"],
    ["deno", "console.log(1)", ["deno", "run", "-"], "console.log(1)"],
    ["perl", "print 1", ["perl"], "print 1"],
    ["tclsh", "puts 1", ["tclsh"], "puts 1"],
    ["awk", "BEGIN { print 1 }", ["awk", "--", "BEGIN { print 1 }"], ""],
    ["gawk", "BEGIN { print 1 }", ["gawk", "--", "BEGIN { print 1 }"], ""],
    ["jq", ".", ["jq", "--null-input", "--", "."], ""],
    ["sqlite3", "select 1;", ["sqlite3", ":memory:"], "select 1;"],
    ["cmd", "echo 1", ["cmd", "/D", "/Q", "/C", "echo 1"], ""],
  ];
  for (const [selector, command, argv, stdin] of cases) {
    assert.deepEqual(invocation(selector, command), { argv, stdin }, selector);
  }

  const uv = ["uv", "run", "--with", "requests", "python", "-"];
  assert.deepEqual(invocation(uv, "import requests"), { argv: uv, stdin: "import requests" });
  const literal = ["tool", "spaces quotes $;", "--literal"];
  assert.deepEqual(invocation(literal, "raw\nsource"), { argv: literal, stdin: "raw\nsource" });
  assert.deepEqual(invocation("unknown-interpreter", "raw\nsource"), { argv: ["unknown-interpreter"], stdin: "raw\nsource" });
  assert.deepEqual(invocation("name with spaces", "source"), { argv: ["name with spaces"], stdin: "source" });

  assert.throws(() => invocation([], "x"), /nonempty/);
  assert.throws(() => invocation([""], "x"), /nonblank/);
  assert.throws(() => invocation(["x", 1 as unknown as string], "x"), /only string/);
  assert.throws(() => invocation(["x", "bad\0arg"], "x"), /NUL/);
  assert.throws(() => invocation(" ", "x"), /nonblank/);
  assert.throws(() => invocation("bad\0shell", "x"), /NUL/);
});

test("fixture matrix checks every checked selector and leaves unchecked selectors unparsed", async (t) => {
  await withFixturePath(t, [...CHECKED_SELECTORS, ...EXECUTION_ONLY_SELECTORS], async (cwd) => {
    for (const name of CHECKED_SELECTORS) {
      const capture = join(cwd, "capture", name);
      const valid = await checkedSyntax(name, "fixture valid source", { cwd });
      assert.deepEqual(valid, { kind: "valid" }, name);
      assert.equal(
        readFileSync(`${capture}.stdin`, "utf8"),
        name === "php" ? "<?php\nfixture valid source" : "fixture valid source",
        name,
      );
      assertCheckerArgs(name, capturedArgs(capture));

      const invalidResult = await checkedSyntax(name, "FIXTURE_INVALID source", { cwd });
      assert.equal(invalidResult.kind, "invalid", name);
      if (invalidResult.kind === "invalid") assert.match(invalidResult.diagnostic, /fixture invalid|fixture syntax error/i, name);
    }

    for (const name of EXECUTION_ONLY_SELECTORS) {
      assert.deepEqual(await checkedSyntax(name, "FIXTURE_INVALID source", { cwd }), { kind: "none" }, name);
      assert.equal(existsSync(join(cwd, "capture", `${name}.stdin`)), false, `${name} checker should not start`);
    }
    assert.deepEqual(await checkedSyntax(["python3", "-"], "print(", { cwd }), { kind: "none" });
    assert.deepEqual(await checkedSyntax("unknown-interpreter", "(", { cwd }), { kind: "none" });
    assert.deepEqual(await checkedSyntax("constructor", "(", { cwd }), { kind: "none" });
  });
});

test("checkedSyntax reports launch failure, timeout and cancellation separately from syntax", async (t) => {
  const cwd = workspace(t);
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "bash"), "#!/bin/sh\nwhile :; do :; done\n", { mode: 0o755 });
  const previousPath = process.env.PATH;
  process.env.PATH = bin;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });

  const timed = await checkedSyntax("bash", "echo valid", { cwd, timeoutMs: 50 });
  assert.equal(timed.kind, "error");
  if (timed.kind === "error") assert.match(timed.diagnostic, /timed out/);

  const controller = new AbortController();
  const running = checkedSyntax("bash", "echo valid", { cwd, signal: controller.signal, timeoutMs: 5_000 });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(running, (error) => (error as Error).name === "AbortError");

  process.env.PATH = join(cwd, "empty-path");
  const missing = await checkedSyntax("bash", "echo valid", { cwd });
  assert.equal(missing.kind, "error");
  if (missing.kind === "error") assert.match(missing.diagnostic, /failed to start|ENOENT/);
  assert.equal((await checkedSyntax("bash", "echo valid", { cwd, timeoutMs: 0 })).kind, "error");
});

test("real shell and PowerShell adapters parse selected dialects without executing sentinel writes", async (t) => {
  const cwd = workspace(t);
  const shellInvalid: Record<string, string> = {
    bash: "echo \"unterminated",
    sh: "echo \"unterminated",
    dash: "echo \"unterminated",
    ash: "echo \"unterminated",
    zsh: "echo \"unterminated",
    fish: "if true",
    ksh: "echo \"unterminated",
    ksh93: "echo \"unterminated",
    mksh: "echo \"unterminated",
  };
  const checked: string[] = [];
  for (const name of Object.keys(shellInvalid)) {
    if (!onPath(name)) continue;
    checked.push(name);
    const sentinel = join(cwd, `${name}-sentinel`);
    const valid = await checkedSyntax(name, `printf checked >${shellQuote(sentinel)}`, { cwd });
    assert.deepEqual(valid, { kind: "valid" }, name);
    assert.equal(existsSync(sentinel), false, name);
    const invalidResult = await checkedSyntax(name, shellInvalid[name], { cwd });
    assert.equal(invalidResult.kind, "invalid", name);
  }
  assert.ok(checked.includes("bash"), "the test environment should provide real bash");
  t.diagnostic(`real shell selectors checked: ${checked.join(", ")}`);
  if (checked.includes("fish")) {
    const fishOnly = "function x\n echo x\nend";
    assert.deepEqual(await checkedSyntax("fish", fishOnly, { cwd }), { kind: "valid" });
    assert.equal((await checkedSyntax("bash", fishOnly, { cwd })).kind, "invalid");
  }

  const heredoc = await checkedSyntax("bash", "cat <<EOF\nhello", { cwd });
  assert.equal(heredoc.kind, "invalid");
  if (heredoc.kind === "invalid") assert.match(heredoc.diagnostic, /here-document.*end-of-file/);

  const startup = join(cwd, "startup-env");
  const startupSentinel = join(cwd, "startup-sentinel");
  writeFileSync(startup, `printf startup-ran >${shellQuote(startupSentinel)}\n`);
  const previousBashEnv = process.env.BASH_ENV;
  process.env.BASH_ENV = startup;
  try {
    assert.deepEqual(await checkedSyntax("bash", "echo valid", { cwd }), { kind: "valid" });
  } finally {
    if (previousBashEnv === undefined) delete process.env.BASH_ENV;
    else process.env.BASH_ENV = previousBashEnv;
  }
  assert.equal(existsSync(startupSentinel), false);

  if (!realPowerShell) return t.skip("Set PWSH to a supported engine");
  isolateHome(t);
  const bin = join(cwd, "pwsh-bin");
  mkdirSync(bin);
  symlinkSync(realPowerShell, join(bin, "pwsh"));
  symlinkSync(realPowerShell, join(bin, "powershell"));
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
  try {
    for (const name of ["pwsh", "powershell"]) {
      const sentinel = join(cwd, `${name}-sentinel`);
      const command = `New-Item -Path ${powerShellQuote(sentinel)} -ItemType File`;
      assert.deepEqual(await checkedSyntax(name, command, { cwd, timeoutMs: 10_000 }), { kind: "valid" }, name);
      assert.equal(existsSync(sentinel), false, name);
      const invalidResult = await checkedSyntax(name, "Get-ChildItem |", { cwd, timeoutMs: 10_000 });
      assert.equal(invalidResult.kind, "invalid", name);
      if (invalidResult.kind === "invalid") assert.match(invalidResult.diagnostic, /empty pipe/i);
    }
  } finally {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  }
});

test("real Python, Node, Ruby and Lua adapters compile multiline Unicode source without executing it", async (t) => {
  const cwd = workspace(t);
  const covered: string[] = [];
  // The agent harness can shadow node with a TypeScript-checking fallback. Prefer the real system binary.
  if (existsSync("/usr/bin/node")) {
    const bin = join(cwd, "real-bin");
    mkdirSync(bin);
    symlinkSync("/usr/bin/node", join(bin, "node"));
    const previousPath = process.env.PATH;
    process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
    t.after(() => {
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
    });
  }

  for (const name of ["python", "python3"]) {
    if (!onPath(name)) continue;
    covered.push(name);
    const sentinel = join(cwd, `${name}-sentinel`);
    const source = `# héllo 世界\nvalue = "🚀"\nopen(${JSON.stringify(sentinel)}, "w").write(value)\n`;
    assert.deepEqual(await checkedSyntax(name, source, { cwd }), { kind: "valid" }, name);
    assert.equal(existsSync(sentinel), false, name);
    assert.equal((await checkedSyntax(name, "print(", { cwd })).kind, "invalid", name);
  }

  if (onPath("node")) {
    covered.push("node");
    const sentinel = join(cwd, "node-sentinel");
    const source = `// héllo 世界\nrequire("fs").writeFileSync(${JSON.stringify(sentinel)}, "🚀");\n`;
    assert.deepEqual(await checkedSyntax("node", source, { cwd }), { kind: "valid" });
    assert.equal(existsSync(sentinel), false);
    assert.equal((await checkedSyntax("node", "const x = ;", { cwd })).kind, "invalid");
  }

  if (onPath("ruby")) {
    covered.push("ruby");
    const sentinel = join(cwd, "ruby-sentinel");
    const source = `# héllo 世界\nFile.write(${JSON.stringify(sentinel)}, "🚀")\n`;
    assert.deepEqual(await checkedSyntax("ruby", source, { cwd }), { kind: "valid" });
    assert.equal(existsSync(sentinel), false);
    assert.equal((await checkedSyntax("ruby", "if true", { cwd })).kind, "invalid");
  }

  for (const name of ["lua", "lua5.1", "lua5.4", "luajit"]) {
    if (!onPath(name)) continue;
    covered.push(name);
    const sentinel = join(cwd, `${name}-sentinel`);
    const source = `-- héllo 世界\nio.open(${JSON.stringify(sentinel)}, "w"):write("🚀")\n`;
    assert.deepEqual(await checkedSyntax(name, source, { cwd }), { kind: "valid" }, name);
    assert.equal(existsSync(sentinel), false, name);
    assert.equal((await checkedSyntax(name, "local =", { cwd })).kind, "invalid", name);
  }

  if (onPath("lua5.1") && onPath("lua5.4")) {
    const integerDivision = "local x = 3 // 2";
    assert.equal((await checkedSyntax("lua5.1", integerDivision, { cwd })).kind, "invalid");
    assert.deepEqual(await checkedSyntax("lua5.4", integerDivision, { cwd }), { kind: "valid" });
  }
  assert.ok(covered.length > 0, "expected at least one real task-2.2 engine");
  t.diagnostic(`real task 2.2 selectors checked: ${covered.join(", ")}; php, PyPy, nodejs, lua5.2 and lua5.3 are fixture-covered when absent`);
});

function runInvocation(selector: string, command: string, cwd: string) {
  const selected = invocation(selector, command);
  return spawnSync(selected.argv[0], selected.argv.slice(1), {
    cwd,
    input: selected.stdin,
    encoding: "utf8",
    timeout: 10_000,
  });
}

test("real checked adapters also execute through their invocation transport", async (t) => {
  const cwd = workspace(t);
  isolateHome(t);
  const scripts: Record<string, [string, RegExp]> = {
    bash: ["printf 'bash-ok\\n'", /bash-ok/],
    sh: ["printf 'sh-ok\\n'", /sh-ok/],
    dash: ["printf 'dash-ok\\n'", /dash-ok/],
    ash: ["printf 'ash-ok\\n'", /ash-ok/],
    zsh: ["printf 'zsh-ok\\n'", /zsh-ok/],
    fish: ["echo fish-ok", /fish-ok/],
    ksh: ["printf 'ksh-ok\\n'", /ksh-ok/],
    ksh93: ["printf 'ksh93-ok\\n'", /ksh93-ok/],
    mksh: ["printf 'mksh-ok\\n'", /mksh-ok/],
    python: ["print('python-ok')", /python-ok/],
    python3: ["print('python3-ok')", /python3-ok/],
    pypy: ["print('pypy-ok')", /pypy-ok/],
    pypy3: ["print('pypy3-ok')", /pypy3-ok/],
    node: ["console.log('node-ok')", /node-ok/],
    nodejs: ["console.log('nodejs-ok')", /nodejs-ok/],
    php: ["echo \"php-ok\\n\";", /php-ok/],
    ruby: ["puts 'ruby-ok'", /ruby-ok/],
    lua: ["print('lua-ok')", /lua-ok/],
    "lua5.1": ["print('lua51-ok')", /lua51-ok/],
    "lua5.2": ["print('lua52-ok')", /lua52-ok/],
    "lua5.3": ["print('lua53-ok')", /lua53-ok/],
    "lua5.4": ["print('lua54-ok')", /lua54-ok/],
    luajit: ["print('luajit-ok')", /luajit-ok/],
    Rscript: ["cat('r-ok\\n')", /r-ok/],
    julia: ["println(\"julia-ok\")", /julia-ok/],
    elixir: ["IO.puts(\"elixir-ok\")", /elixir-ok/],
  };
  const bin = join(cwd, "real-bin");
  mkdirSync(bin);
  if (realPowerShell) symlinkSync(realPowerShell, join(bin, "pwsh"));
  if (existsSync("/usr/bin/node")) symlinkSync("/usr/bin/node", join(bin, "node"));
  const previousPath = process.env.PATH;
  process.env.PATH = `${bin}${delimiter}${previousPath ?? ""}`;
  t.after(() => {
    if (previousPath === undefined) delete process.env.PATH;
    else process.env.PATH = previousPath;
  });
  if (realPowerShell) scripts.pwsh = ["Write-Output 'pwsh-ok'", /pwsh-ok/];

  const executed: string[] = [];
  for (const [name, [source, expected]] of Object.entries(scripts)) {
    if (!onPath(name)) continue;
    const result = runInvocation(name, source, cwd);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.match(result.stdout, expected, name);
    executed.push(name);
  }
  assert.ok(executed.includes("bash"), "the test environment should execute real bash");
  t.diagnostic(`real checked-selector executions: ${executed.join(", ")}`);
});

test("real execution-only adapters keep runtime behavior while checkedSyntax returns none", async (t) => {
  const cwd = workspace(t);
  for (const name of EXECUTION_ONLY_SELECTORS) {
    assert.deepEqual(await checkedSyntax(name, "deliberately invalid (", { cwd }), { kind: "none" }, name);
  }

  if (onPath("perl")) {
    const sentinel = join(cwd, "perl-begin-sentinel");
    const source = `BEGIN { open(my $fh, ">", ${JSON.stringify(sentinel)}) or die $!; print $fh "ran"; close($fh) }\n`;
    assert.deepEqual(await checkedSyntax("perl", source, { cwd }), { kind: "none" });
    const result = runInvocation("perl", source, cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(sentinel, "utf8"), "ran");
  } else {
    t.diagnostic("real perl unavailable");
  }

  for (const name of ["awk", "gawk"]) {
    if (!onPath(name)) continue;
    const program = `BEGIN { print "literal ${name} spaces; $quotes" }`;
    const selected = invocation(name, program);
    assert.deepEqual(selected.argv, [name, "--", program]);
    assert.equal(selected.stdin, "");
    const result = runInvocation(name, program, cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, new RegExp(`literal ${name} spaces`));
  }

  if (onPath("jq")) {
    const filter = `{message: "literal jq spaces; $quotes"}`;
    const selected = invocation("jq", filter);
    assert.deepEqual(selected.argv, ["jq", "--null-input", "--", filter]);
    assert.equal(selected.stdin, "");
    const result = runInvocation("jq", filter, cwd);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /literal jq spaces/);
  }

  const simpleExecution: Array<[string, string, RegExp]> = [
    ["tclsh", "puts tcl-ok", /tcl-ok/],
    ["bun", "console.log('bun-ok')", /bun-ok/],
    ["deno", "console.log('deno-ok')", /deno-ok/],
    ["sqlite3", "select 'sqlite-ok';", /sqlite-ok/],
  ];
  const executed: string[] = [];
  for (const [name, source, output] of simpleExecution) {
    if (!onPath(name)) continue;
    const result = runInvocation(name, source, cwd);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
    assert.match(result.stdout, output, name);
    executed.push(name);
  }
  t.diagnostic(`real execution-only selectors run: perl, awk, gawk, jq when present plus ${executed.join(", ")}; nu and cmd are fixture-covered when absent`);
});
