import { spawn } from "node:child_process";
import {
  createBashToolDefinition, createPowerShellToolDefinition, SettingsManager, VERSION,
  type AgentToolResult, type AgentToolUpdateCallback, type BashToolDetails, type BashToolInput,
  type ExtensionAPI, type ExtensionToolContext, type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { invocation, type Invocation } from "./interpreters.ts";
import { shellToolIds } from "./ownership.ts";

export type Input = BashToolInput & { shell?: string | string[]; check?: string[]; skipCheck?: boolean };
export type Result = AgentToolResult<BashToolDetails | undefined>;
export interface Call {
  shell: string;
  id: string;
  input: Input;
  ctx: ExtensionToolContext;
  signal?: AbortSignal;
  update?: AgentToolUpdateCallback<BashToolDetails | undefined>;
  argv?: string[];
  shellPath?: string;
  prefix?: string;
  run(signal?: AbortSignal): Promise<Result>;
}

// Older downstream releases attached process cleanup to built-ins only.
export function supported(version: string) {
  const fork = /^(\d+)\.(\d+)\.\d+-xz\.(\d+)/.exec(version);
  return !fork || +fork[1] > 1 || (+fork[1] === 1 && (+fork[2] > 10 || (+fork[2] === 10 && +fork[3] >= 520)));
}

function direct(cwd: string, { argv: [file, ...args], stdin }: Invocation) {
  return createBashToolDefinition(cwd, { operations: {
    exec(_source, dir, { signal, timeout, env, onData }) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(new Error("aborted"));
        const grouped = process.platform !== "win32";
        const child = spawn(file, args, { cwd: dir, env, detached: grouped, windowsHide: true, stdio: "pipe" });
        let stopped: string | undefined;
        const stop = (reason: string) => {
          if (stopped) return;
          stopped = reason;
          if (grouped && child.pid) {
            try { process.kill(-child.pid, "SIGKILL"); return; } catch { /* The host may already own the group. */ }
          }
          child.kill("SIGKILL");
        };
        const abort = () => stop("aborted");
        const timer = timeout && timeout > 0 ? setTimeout(() => stop(`timeout:${timeout}`), timeout * 1000) : undefined;
        signal?.addEventListener("abort", abort, { once: true });
        child.stdout.on("data", onData);
        child.stderr.on("data", onData);
        child.stdin.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") stop(e.message); });
        child.once("error", reject);
        child.once("close", (exitCode, sig) => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          if (stopped || exitCode === null) reject(new Error(stopped ?? `Interpreter terminated by ${sig}`));
          else resolve({ exitCode });
        });
        child.stdin.end(stdin);
      });
    },
  } });
}

function isBuiltinShell({ name, sourceInfo }: ToolInfo) {
  return sourceInfo.source === "builtin" && shellToolIds.some(id => id === name);
}

const argv = Type.Array(Type.String(), { minItems: 1 });
export function registerShells(pi: ExtensionAPI, execute: (call: Call) => Promise<Result>, cwd?: string) {
  pi.on("session_start", (_, ctx) => {
    const active = pi.getActiveTools();
    const tools = pi.getAllTools();
    // Pi registers PowerShell on every platform, but its local backend requires Windows.
    const builtins = tools.filter(isBuiltinShell).map(t => t.name)
      .filter(name => name !== "powershell" || process.platform === "win32");
    if (!builtins.length) return;
    const names = builtins.filter(name => active.includes(name));
    if (!supported(VERSION) || tools.some(t => t.name === "shell")) {
      ctx.ui.notify("Cannot activate unified shell: unsupported host or existing shell provider", "warning");
      return;
    }
    const name = (names.length ? names : builtins).includes("bash") ? "bash" : "powershell";
    const settings = SettingsManager.inMemory(pi.getSettings());
    const shellPath = name === "bash" ? settings.getShellPath() : undefined;
    const prefix = name === "bash" ? settings.getShellCommandPrefix() : undefined;
    const native = name === "bash" ? createBashToolDefinition(cwd ?? ctx.cwd, { shellPath, commandPrefix: prefix })
      : createPowerShellToolDefinition(cwd ?? ctx.cwd);
    pi.registerTool({
      ...native, name: "shell", label: "Shell", defaultActive: names.length > 0,
      prepareLoadout({ declared }) {
        const descriptions: Record<string, string> = {};
        for (const { name, description } of pi.getAllTools().filter(isBuiltinShell)) {
          if (declared.some(tool => tool.name === name)) {
            descriptions[name] = "For other interpreters, prefer the `shell` tool instead of wrapping code in Bash or PowerShell. " + description;
          }
        }
        return { descriptions };
      },
      description: "Run source in the default shell or an installed interpreter. Use a name for built-in checks or literal argv for stdin. Missing checks retain failure review.",
      promptSnippet: "Run commands or scripts directly in a selected interpreter",
      parameters: Type.Object({
        ...native.parameters.properties,
        shell: Type.Optional(Type.Union([Type.String(), argv], { description: "Interpreter name (e.g. python3) or literal argv reading stdin. Omit for the configured shell." })),
        check: Type.Optional(Type.Array(Type.String(), { minItems: 1, description: "External checker argv receiving source on stdin. Overrides built-in parsing." })),
        skipCheck: Type.Optional(Type.Boolean({ description: "Bypass parsing and review for this submission only." })),
      }),
      execute(id, input, signal, update, context) {
        const { command, timeout, shell, check } = input;
        if (check !== undefined) invocation(check, command);
        const program = shell === undefined ? undefined : invocation(shell, command);
        const target = program ? direct(cwd ?? context.cwd, program) : native;
        return execute({
          shell: Array.isArray(shell) ? JSON.stringify(shell) : shell ?? name, id, input, ctx: context, signal, update,
          ...(program ? { argv: program.argv } : { shellPath, prefix }),
          run: (abort = signal) => target.execute(id, { command, timeout }, abort, update, context),
        });
      },
    });
    // Registration can reactivate the entire allowlist. Keep a narrower session selection.
    const refreshed = pi.getActiveTools();
    if (refreshed.some(id => id !== "shell" && !active.includes(id))) {
      pi.setActiveTools(names.length && refreshed.includes("shell") ? [...active, "shell"] : active);
    }
  });
}
