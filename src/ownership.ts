export type ShellName = "bash" | "powershell";

export interface InstallationPlan {
  /** Shells whose agent-facing tools this extension replaces. */
  readonly wrap: readonly ShellName[];
  /** Set when the native tools stay in place. */
  readonly limitation?: string;
}

const OWNERSHIP_LIMITATION =
  "Process ownership is enabled, and this extension cannot receive the host process registry. Native bash and powershell stay in place so process cleanup is not replaced by an unmanaged backend. Start Pi with --no-process-ownership (PI_NO_PROCESS_OWNERSHIP=1) to install command repair.";

/**
 * The host enables process ownership unless PI_NO_PROCESS_OWNERSHIP=1, and it
 * injects that registry only into the built-in shell definitions. An extension
 * cannot see the registry, so wrapping while ownership is on would drop cleanup.
 * Only tools the host already activated are wrapped, so a disabled shell stays disabled.
 */
export function planShellInstallation(input: {
  readonly ownershipOptOut: boolean;
  readonly activeTools: readonly string[];
}): InstallationPlan {
  if (!input.ownershipOptOut) {
    return { wrap: [], limitation: OWNERSHIP_LIMITATION };
  }
  const wrap: ShellName[] = [];
  if (input.activeTools.includes("bash")) wrap.push("bash");
  if (input.activeTools.includes("powershell")) wrap.push("powershell");
  return { wrap };
}

export function ownershipOptOutFromEnv(env: NodeJS.ProcessEnv): boolean {
  return env.PI_NO_PROCESS_OWNERSHIP === "1";
}
