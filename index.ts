import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installShellRepair } from "./src/install.ts";

export default function piTheRightShell(pi: ExtensionAPI): void {
  installShellRepair(pi);
}

export { installShellRepair, installShellRepair as install } from "./src/install.ts";
export { planShellInstallation, ownershipOptOutFromEnv } from "./src/ownership.ts";
export { createWrappedShellTool } from "./src/wrap.ts";
