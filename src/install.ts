import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { ownershipOptOutFromEnv, planShellInstallation, type InstallationPlan } from "./ownership.ts";
import { createWrappedShellTool } from "./wrap.ts";

export interface InstallOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

export function installationPlanFor(pi: Pick<ExtensionAPI, "getActiveTools">, env: NodeJS.ProcessEnv): InstallationPlan {
  return planShellInstallation({
    ownershipOptOut: ownershipOptOutFromEnv(env),
    activeTools: pi.getActiveTools(),
  });
}

export function installShellRepair(pi: ExtensionAPI, options: InstallOptions = {}): void {
  const env = options.env ?? process.env;
  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    const plan = installationPlanFor(pi, env);
    if (plan.limitation) {
      ctx.ui.notify(plan.limitation, "warning");
      return;
    }
    const settings = pi.getSettings();
    for (const shell of plan.wrap) {
      pi.registerTool(
        createWrappedShellTool(shell, {
          cwd: options.cwd ?? ctx.cwd,
          shellPath: shell === "bash" ? settings.shellPath : undefined,
          commandPrefix: shell === "bash" ? settings.shellCommandPrefix : undefined,
        }),
      );
    }
  });
}
