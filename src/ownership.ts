import { VERSION } from "@earendil-works/pi-coding-agent";

export const shellToolIds = ["bash", "powershell"] as const;
export type ShellName = typeof shellToolIds[number];
export interface InstallationPlan {
  readonly wrap: readonly ShellName[];
  readonly limitation?: string;
}

// Older downstream releases attached cleanup only to built-ins. 520 is the verified baseline.
export function planShellInstallation(input: {
  readonly activeTools: readonly string[];
  readonly version?: string;
  /** @deprecated The host owns process cleanup. No opt-out is required. */
  readonly ownershipOptOut?: boolean;
}): InstallationPlan {
  const fork = /^(\d+)\.(\d+)\.\d+-xz\.(\d+)/.exec(input.version ?? VERSION);
  if (fork && +fork[1] === 1 && (+fork[2] < 10 || (+fork[2] === 10 && +fork[3] < 520))) {
    return { wrap: [], limitation: "Upgrade xz Pi to 1.10.0-xz.520 or newer. Keeping the native shell tools for process cleanup." };
  }
  return { wrap: shellToolIds.filter((shell) => input.activeTools.includes(shell)) };
}

/** @deprecated Kept for existing SDK callers. Installation never reads this switch. */
export function ownershipOptOutFromEnv(env: NodeJS.ProcessEnv): boolean {
  return env.PI_NO_PROCESS_OWNERSHIP === "1";
}
