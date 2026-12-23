import { spawnSync } from "node:child_process";
import fs, { lstatSync, readdirSync, realpathSync, type BigIntStats } from "node:fs";
import { isAbsolute, join } from "node:path";
import { getAgentDir, getShellConfig } from "@earendil-works/pi-coding-agent";
import type { Call } from "./wrap.ts";

// Only a trusted embedding that controls every writer can grant this lease. Never infer it
// from a directory's mode, a path under /tmp, a model argument, or a file in the project.
export interface WorkspaceLease {
  cwd: string;
  exclusive(): boolean;
}

export type Replay = { kind: "unknown" } | { kind: "clean" } | {
  kind: "directory";
  path: string;
  unchanged(): boolean;
};
const unknown: Replay = { kind: "unknown" };
const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });
function sameDirectory(path: string, expected: BigIntStats) {
  const now = stat(path);
  return now?.isDirectory() === true && now.dev === expected.dev && now.ino === expected.ino && now.ctimeNs === expected.ctimeNs;
}

// Recognize only literal, unexpanded words. An arbitrary exit 127 is not evidence:
// check that no executable existed in the native PATH before and after the attempt.
export function before(call: Call, lease?: WorkspaceLease): (exit: number) => Replay {
  const unsafe = () => unknown;
  if (call.shell !== "bash" || call.prefix || process.platform !== "linux") return unsafe;
  const match = /^(?:mkdir ([a-zA-Z0-9_][\w.-]*) && )?([a-zA-Z][\w-]*)(?: +[a-zA-Z0-9_./:-]+)*$/.exec(call.input.command);
  if (!match) return unsafe;
  const [, directory, name] = match;
  const cwd = call.ctx.cwd;
  try {
    const shell = getShellConfig(call.shellPath).shell;
    if (!["/bin/bash", "/usr/bin/bash"].includes(shell)) return unsafe;
    if (Object.keys(process.env).some((key) => /^(BASH_FUNC_|BASH_ENV$|ENV$|SHELLOPTS$|BASHOPTS$|LD_PRELOAD$|LD_AUDIT$)/.test(key))) return unsafe;
    const path = process.env.PATH;
    if (!path) return unsafe;
    const bin = join(getAgentDir(), "bin");
    const dirs = path.split(":");
    if (!dirs.includes(bin)) dirs.unshift(bin);
    if (!dirs.every(isAbsolute)) return unsafe;
    const missing = () => process.env.PATH === path && dirs.every((dir) => !stat(join(dir, name)));
    if (!missing()) return unsafe;
    // PATH alone misses builtins such as eval and source, which can themselves return 127.
    const probe = spawnSync(shell, ["--noprofile", "--norc", "-c", 'type -t -- "$1"', "check", name],
      { cwd, timeout: 1500, env: { PATH: dirs.join(":") }, encoding: "utf8" });
    if (probe.status !== 1 || probe.error || probe.stdout || probe.stderr) return unsafe;
    if (!directory) return (exit) => exit === 127 && missing() ? { kind: "clean" } : unknown;
    if (!lease || lease.cwd !== cwd || !lease.exclusive() || realpathSync(cwd) !== cwd) return unsafe;
    const mkdir = dirs.map((dir) => join(dir, "mkdir")).find((file) => stat(file));
    if (!mkdir || !["/bin/mkdir", "/usr/bin/mkdir"].includes(mkdir)) return unsafe;
    const target = join(cwd, directory);
    if (stat(target)) return unsafe;
    return (exit) => {
      if (exit !== 127 || !missing() || !lease.exclusive()) return unknown;
      const created = stat(target);
      if (!created?.isDirectory() || readdirSync(target).length) return unknown;
      const parent = stat(cwd)!;
      return { kind: "directory", path: target, unchanged: () => lease.exclusive() &&
        sameDirectory(cwd, parent) && sameDirectory(target, created) && !readdirSync(target).length };
    };
  } catch {
    return unsafe;
  }
}

export function restore(plan: Replay, current: () => boolean, steps: string[]) {
  if (!current() || plan.kind === "unknown") return "refused";
  if (plan.kind === "clean") return "ready";
  try {
    if (!plan.unchanged() || !current()) return "refused";
  } catch { return "refused"; }
  steps.push(`Undo: remove empty directory ${plan.path}`);
  try {
    fs.rmdirSync(plan.path);
    steps.push(`Verify absence: ${plan.path}`);
    if (stat(plan.path)) return "uncertain";
    steps.push("Verified restoration");
    return current() ? "ready" : "refused";
  } catch { return "uncertain"; }
}
