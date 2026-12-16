import {
  createBashToolDefinition,
  createPowerShellToolDefinition,
  type BashToolOptions,
  type ExtensionToolContext,
  type PowerShellToolOptions,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { executeShellCall, type RepairHooks } from "./call.ts";
import type { ShellName } from "./ownership.ts";
import { shellInputSchema, type ShellInput } from "./schema.ts";

export interface WrappedShellOptions {
  readonly cwd: string;
  readonly shellPath?: string;
  readonly commandPrefix?: string;
  readonly powershellPath?: string;
  readonly bash?: BashToolOptions;
  readonly powershell?: PowerShellToolOptions;
  readonly hooks: RepairHooks;
  readonly check?: Parameters<typeof executeShellCall>[0]["check"];
  readonly undo?: Parameters<typeof executeShellCall>[0]["undo"];
}

function nativeDefinition(shell: ShellName, options: WrappedShellOptions): ToolDefinition<any, any, any> {
  if (shell === "bash") {
    return createBashToolDefinition(options.cwd, {
      ...options.bash,
      ...(options.shellPath === undefined ? {} : { shellPath: options.shellPath }),
      ...(options.commandPrefix === undefined ? {} : { commandPrefix: options.commandPrefix }),
    });
  }
  return createPowerShellToolDefinition(options.cwd, options.powershell);
}

/**
 * Same-name shell tool. Rendering, prompt metadata, cwd, prefix, timeout, and
 * execution come from the native definition. Only `skipCheck` is added, and it
 * is removed before the backend sees the call.
 */
export function createWrappedShellTool(shell: ShellName, options: WrappedShellOptions): ToolDefinition<any, any, any> {
  const native = nativeDefinition(shell, options);
  return {
    name: native.name,
    label: native.label,
    description: native.description,
    promptSnippet: native.promptSnippet,
    promptGuidelines: native.promptGuidelines,
    parameters: shellInputSchema,
    outputSchema: native.outputSchema,
    constrainedSampling: native.constrainedSampling,
    renderShell: native.renderShell,
    renderCall: native.renderCall,
    renderResult: native.renderResult,
    async execute(toolCallId, params: ShellInput, signal, onUpdate, ctx: ExtensionToolContext) {
      return executeShellCall({
        shell,
        toolCallId,
        params,
        signal,
        onUpdate,
        ctx,
        native,
        commandPrefix: options.commandPrefix,
        shellPath: options.shellPath,
        powershellPath: options.powershellPath,
        hooks: options.hooks,
        ...(options.check ? { check: options.check } : {}),
        ...(options.undo ? { undo: options.undo } : {}),
      });
    },
  };
}
