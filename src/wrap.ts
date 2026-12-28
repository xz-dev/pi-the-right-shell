import {
  createBashToolDefinition, createPowerShellToolDefinition,
  type AgentToolResult, type AgentToolUpdateCallback, type BashToolDetails, type BashToolOptions,
  type ExtensionAPI, type ExtensionToolContext, type PowerShellToolOptions, type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { checked } from "./call.ts";
import type { StoredTrace } from "./history.ts";
import type { ShellName } from "./ownership.ts";
import { permissions } from "./permissions.ts";
import { progressRenderer } from "./progress.ts";
import type { WorkspaceLease } from "./replay.ts";
import { nativeShellInput, shellInputSchema, type ShellInput } from "./schema.ts";

export type Result = AgentToolResult<BashToolDetails | undefined>;
export interface Call {
  shell: ShellName;
  id: string;
  input: ShellInput;
  ctx: ExtensionToolContext;
  signal?: AbortSignal;
  update?: AgentToolUpdateCallback<BashToolDetails | undefined>;
  shellPath?: string;
  prefix?: string;
  run(signal?: AbortSignal, onUpdate?: Call["update"]): Promise<Result>;
}

export interface WrappedShellOptions {
  readonly cwd: string;
  readonly shellPath?: string;
  readonly commandPrefix?: string;
  readonly powershellPath?: string;
  readonly bash?: BashToolOptions;
  readonly powershell?: PowerShellToolOptions;
  readonly hooks: Pick<ExtensionAPI, "appendUsage" | "getThinkingLevel"> & {
    appendEntry(data: StoredTrace): void;
    blockImages(): boolean;
  };
  readonly check?: (request: { shell: ShellName; command: string; commandPrefix?: string; shellPath?: string;
    powershellPath?: string; signal?: AbortSignal }) => Promise<{ kind: "valid" } | { kind: "invalid" | "host-error"; diagnostic: string }>;
  readonly lease?: WorkspaceLease;
  readonly auth?: ReturnType<typeof permissions>;
  readonly running?: Set<AbortController>;
}

export function createWrappedShellTool(shell: ShellName, options: WrappedShellOptions): ToolDefinition<typeof shellInputSchema, BashToolDetails | undefined> {
  const shellPath = shell === "bash" ? options.shellPath ?? options.bash?.shellPath : options.powershellPath;
  const prefix = shell === "bash" ? options.commandPrefix ?? options.bash?.commandPrefix : undefined;
  const native = shell === "bash"
    ? createBashToolDefinition(options.cwd, { ...options.bash, shellPath, commandPrefix: prefix })
    : createPowerShellToolDefinition(options.cwd, options.powershell);
  const auth = options.auth ?? permissions();
  return {
    ...native,
    renderResult: progressRenderer(native.renderResult!),
    parameters: shellInputSchema,
    async execute(id, input, signal, update, ctx) {
      const call: Call = { shell, id, input, ctx, signal, update, shellPath, prefix,
        run: (abort = signal, onUpdate = update) => native.execute(id, nativeShellInput(input), abort, onUpdate, ctx) };
      const authorized = auth.reenter(call);
      if (authorized) return authorized;
      signal?.throwIfAborted();
      const controller = new AbortController();
      options.running?.add(controller);
      const abort = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      try {
        if (input.skipCheck === true) return await call.run(abort);
        return await checked(options, call, auth, abort);
      } finally {
        options.running?.delete(controller);
      }
    },
  };
}
