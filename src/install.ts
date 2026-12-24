import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { checked } from "./call.ts";
import { registerHistory } from "./history.ts";
import { registerShells } from "./native.ts";
import { permissions } from "./permissions.ts";
import type { WorkspaceLease } from "./replay.ts";

export interface InstallOptions {
  /** @deprecated The plugin no longer needs to inspect process ownership. */
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
  /** @deprecated Replay now uses the main model's assessment and the host's permissions. */
  readonly lease?: WorkspaceLease;
}

export function installShellRepair(pi: ExtensionAPI, options: InstallOptions = {}): void {
  const auth = permissions(pi);
  registerHistory(pi);
  const running = new Set<AbortController>();
  function stop() { for (const controller of running) controller.abort(); }
  pi.on("session_shutdown", stop);
  pi.on("session_tree", stop);
  registerShells(pi, async (call) => {
    const authorized = auth.reenter(call);
    if (authorized) return authorized;
    const controller = new AbortController();
    running.add(controller);
    const signal = call.signal ? AbortSignal.any([controller.signal, call.signal]) : controller.signal;
    try {
      signal.throwIfAborted();
      if (call.input.skipCheck === true) return await call.run(signal);
      return await checked({ cwd: options.cwd ?? call.ctx.cwd, hooks: {
        appendEntry: data => pi.appendEntry("pi-the-right-shell", data),
        appendUsage: record => pi.appendUsage(record),
        getThinkingLevel: () => pi.getThinkingLevel(),
        blockImages: () => pi.getSettings().images?.blockImages === true,
      } }, call, auth, signal);
    } finally {
      running.delete(controller);
    }
  }, options.cwd);
}
