import { spawn } from "node:child_process";
import {
  createBashToolDefinition, createPowerShellToolDefinition, SettingsManager, VERSION,
  type AgentToolResult, type AgentToolUpdateCallback, type BashToolDetails, type BashToolInput,
  type ExtensionAPI, type ExtensionToolContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { invocation, type Invocation } from "./interpreters.ts";
import { shellToolIds, type ShellName } from "./ownership.ts";
import { progressRenderer } from "./progress.ts";
import { nativeShellInput } from "./schema.ts";

export type Input = BashToolInput & { shell?: string | string[]; check?: string[]; skipCheck?: boolean };
export type Result = AgentToolResult<BashToolDetails | undefined>;
export interface Call {
  nativeTool?: ShellName;
  ownsTool?: (name: string) => boolean;
  shell: string;
  id: string;
  input: Input;
  ctx: ExtensionToolContext;
  signal?: AbortSignal;
  update?: AgentToolUpdateCallback<BashToolDetails | undefined>;
  argv?: string[];
  shellPath?: string;
  prefix?: string;
  run(signal?: AbortSignal, onUpdate?: Call["update"]): Promise<Result>;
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

const argv = Type.Array(Type.String(), { minItems: 1 });
export function registerShells(pi: ExtensionAPI, execute: (call: Call) => Promise<Result>, cwd?: string) {
  // Let startup and resource discovery finish registering remote and sandboxed tools first.
  const unsubscribe = pi.on("before_agent_start", (event, ctx) => {
    unsubscribe();
    const active = pi.getActiveTools();
    const tools = pi.getAllTools();
    const settings = SettingsManager.inMemory(pi.getSettings());
    const bash = { shellPath: settings.getShellPath(), commandPrefix: settings.getShellCommandPrefix() };
    const dir = cwd ?? ctx.cwd;
    const builtins = shellToolIds.flatMap(name => {
      const tool = tools.find(t => t.name === name);
      if (tool?.sourceInfo.source !== "builtin") return [];
      const native = name === "bash" ? createBashToolDefinition(dir, bash) : createPowerShellToolDefinition(dir);
      // Pi also labels SDK baseToolsOverride entries as built-ins, but drops their prompt metadata.
      if (tool.parameters !== native.parameters || !tool.promptGuidelines) return [];
      return [{ name, native, enabled: active.includes(name) }];
    });
    // Pi declares PowerShell on all platforms, but only Windows can use it as the default backend.
    const backends = builtins.filter(t => t.name !== "powershell" || process.platform === "win32");
    if (!backends.length) return;
    const enabled = backends.find(t => t.enabled);
    if (!supported(VERSION)) {
      ctx.ui.notify("Cannot activate unified shell: unsupported host", "warning");
      return;
    }
    const { name, native } = enabled ?? backends[0];
    const parameters = Type.Object({
      ...native.parameters.properties,
      shell: Type.Optional(Type.Union([Type.String(), argv], { description: "Interpreter name (e.g. python3) or literal argv reading stdin. Omit for the configured shell." })),
      check: Type.Optional(Type.Array(Type.String(), { minItems: 1, description: "External checker argv receiving source on stdin. Overrides built-in parsing." })),
      skipCheck: Type.Optional(Type.Boolean({ description: "Bypass parsing and review for this submission only." })),
    });
    const schemas = new Map<string, object>([["shell", parameters]]);
    const ownsTool = (id: string) => pi.getAllTools().some(t => t.name === id &&
      t.sourceInfo === providers.get(id) && t.parameters === schemas.get(id));
    for (const { name, native } of builtins) {
      const schema = { ...native.parameters };
      schemas.set(name, schema);
      pi.registerTool({
        ...native, renderResult: progressRenderer(native.renderResult!), parameters: schema, defaultActive: false,
        prepareLoadout({ declared }) {
          if (!declared.some(t => t.name === "shell" && t.parameters === parameters)) return;
          return { descriptions: { [name]: "For other interpreters, prefer the `shell` tool instead of wrapping code in Bash or PowerShell. " + native.description } };
        },
        execute(id, input, signal, update, context) {
          const params = nativeShellInput(input);
          return execute({
            nativeTool: name, ownsTool, shell: name, id, input: params, ctx: context, signal, update,
            ...(name === "bash" && { shellPath: bash.shellPath, prefix: bash.commandPrefix }),
            run: (abort = signal, onUpdate = update) => native.execute(id, params, abort, onUpdate, context),
          });
        },
      });
    }
    const shellPath = name === "bash" ? bash.shellPath : undefined;
    const prefix = name === "bash" ? bash.commandPrefix : undefined;
    const promptSnippet = "Run commands or scripts directly in a selected interpreter";
    if (!tools.some(t => t.name === "shell")) pi.registerTool({
      ...native, renderResult: progressRenderer(native.renderResult!), name: "shell", label: "Shell", defaultActive: !!enabled,
      description: "Run source in the default shell or an installed interpreter. Use a name for built-in checks or literal argv for stdin. Missing checks retain failure review.",
      promptSnippet,
      parameters,
      execute(id, input, signal, update, context) {
        const { command, timeout, shell, check } = input;
        if (check !== undefined) invocation(check, command);
        const program = shell === undefined ? undefined : invocation(shell, command);
        const target = program ? direct(cwd ?? context.cwd, program) : native;
        return execute({
          ownsTool, shell: Array.isArray(shell) ? JSON.stringify(shell) : shell ?? name, id, input, ctx: context, signal, update,
          ...(program ? { argv: program.argv } : { shellPath, prefix }),
          run: (abort = signal, onUpdate = update) => target.execute(id, { command, timeout }, abort, onUpdate, context),
        });
      },
    });
    // Another provider can reuse a schema. Pin Pi's registration source before any nested calls.
    const providers = new Map(pi.getAllTools().filter(t => t.parameters === schemas.get(t.name))
      .map(t => [t.name, t.sourceInfo]));
    // Registration can reactivate the entire allowlist. Keep a narrower session selection.
    const refreshed = pi.getActiveTools();
    const ours = ownsTool("shell");
    // Pi can also restore a pending shell from an older shell-only transcript.
    if (refreshed.some(id => !active.includes(id) && !(ours && id === "shell"))) {
      pi.setActiveTools(enabled && ours && refreshed.includes("shell") ? [...active, "shell"] : active);
    }
    if (ours) {
      event.systemPromptOptions.toolSnippets.shell = promptSnippet;
      if (native.promptGuidelines) event.systemPromptOptions.toolGuidelines.shell = native.promptGuidelines;
    }
  });
}
