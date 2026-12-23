import { SettingsManager, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { registerHistory } from "./history.ts";
import { planShellInstallation } from "./ownership.ts";
import { permissions } from "./permissions.ts";
import type { WorkspaceLease } from "./replay.ts";
import { createWrappedShellTool } from "./wrap.ts";

export interface InstallOptions {
  /** @deprecated The plugin no longer needs to inspect process ownership. */
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  readonly lease?: WorkspaceLease;
}

export function installShellRepair(pi: ExtensionAPI, options: InstallOptions = {}): void {
  const auth = permissions(pi);
  const running = new Set<AbortController>();
  function stop() { for (const controller of running) controller.abort(); }
  pi.on("session_shutdown", stop);
  pi.on("session_tree", stop);
  registerHistory(pi);
  pi.on("session_start", (_, ctx) => {
    const plan = planShellInstallation({ activeTools: pi.getActiveTools() });
    if (plan.limitation) return ctx.ui.notify(plan.limitation, "warning");
    const settings = SettingsManager.inMemory(pi.getSettings());
    const tools = pi.getAllTools();
    for (const shell of plan.wrap) {
      if (shell === "powershell" && process.platform !== "win32") continue;
      if (tools.find((tool) => tool.name === shell)?.sourceInfo.source !== "builtin") continue;
      pi.registerTool(createWrappedShellTool(shell, {
        cwd: options.cwd ?? ctx.cwd,
        shellPath: shell === "bash" ? settings.getShellPath() : undefined,
        commandPrefix: shell === "bash" ? settings.getShellCommandPrefix() : undefined,
        auth, running, lease: options.lease,
        hooks: {
          appendEntry: (data) => pi.appendEntry("pi-the-right-shell", data),
          appendUsage: (record) => pi.appendUsage(record),
          getThinkingLevel: () => pi.getThinkingLevel(),
          blockImages: () => pi.getSettings().images?.blockImages === true,
        },
      }));
    }
  });
}
