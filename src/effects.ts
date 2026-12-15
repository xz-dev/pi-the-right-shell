import { spawnSync } from "node:child_process";
import { lstat, readdir, rmdir } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

export type EffectPlan =
  | { readonly kind: "none" }
  | { readonly kind: "empty-directory"; readonly directory: string }
  | { readonly kind: "unknown"; readonly reason: string };

const READONLY = new Set([
  "basename",
  "cat",
  "cmp",
  "cut",
  "date",
  "diff",
  "dirname",
  "echo",
  "egrep",
  "false",
  "fgrep",
  "file",
  "fold",
  "grep",
  "head",
  "id",
  "ls",
  "nl",
  "printf",
  "pwd",
  "realpath",
  "sort",
  "stat",
  "tail",
  "test",
  "tr",
  "true",
  "type",
  "uname",
  "uniq",
  "wc",
  "which",
  "whoami",
]);

const READONLY_GIT = new Set([
  "blame",
  "describe",
  "diff",
  "log",
  "ls-files",
  "rev-parse",
  "shortlog",
  "show",
  "status",
  "version",
]);

export interface DirectoryProof {
  readonly directory: string;
  readonly absolute: string;
  readonly parentDev: number;
  readonly parentIno: number;
  createdDev?: number;
  createdIno?: number;
  confirmed: boolean;
}

export function commandExists(name: string): boolean {
  if (name.includes("/") || name.includes("\\")) return true;
  const found = spawnSync("which", [name], { encoding: "utf8" });
  return found.status === 0 && found.stdout.trim().length > 0;
}

function splitSegments(source: string): string[] | undefined {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < source.length; index += 1) {
    const ch = source[index] ?? "";
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if ("$`()<>\\{}[]*?".includes(ch)) return undefined;
    if (ch === "&") {
      if (source[index + 1] !== "&") return undefined;
      parts.push(current);
      current = "";
      index += 1;
      continue;
    }
    if (ch === "|") {
      if (source[index + 1] !== "|") return undefined;
      parts.push(current);
      current = "";
      index += 1;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      parts.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote) return undefined;
  parts.push(current);
  return parts.map((part) => part.trim()).filter((part) => part.length > 0);
}

function argvOf(segment: string): string[] | undefined {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  for (const ch of segment) {
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch === " " || ch === "\t") {
      if (current) args.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (quote) return undefined;
  if (current) args.push(current);
  return args;
}

function readonlyCommand(args: readonly string[]): boolean {
  const [name, subcommand] = args;
  if (!name || name.includes("/") || name.includes("\\")) return false;
  if (name === "git") return subcommand !== undefined && READONLY_GIT.has(subcommand);
  if (name === "command" && args[1] === "-v") return true;
  return READONLY.has(name);
}

function safeRelativeDirectory(directory: string): boolean {
  if (!directory || isAbsolute(directory)) return false;
  const segments = directory.split(/[/\\]/);
  return segments.every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}

function classifySegments(segments: readonly string[]): EffectPlan {
  const commands = segments.map(argvOf);
  if (commands.some((args) => args === undefined || args.length === 0)) {
    return { kind: "unknown", reason: "The command is not a simple sequence this extension can classify." };
  }
  const parsed = commands as string[][];
  const effectFree = (command: string[]) => readonlyCommand(command) || !commandExists(command[0] ?? "");
  if (parsed.every(effectFree)) return { kind: "none" };
  const [first, ...rest] = parsed;
  if (!first || first[0] !== "mkdir" || first.length !== 2 || !safeRelativeDirectory(first[1] ?? "")) {
    return { kind: "unknown", reason: "The attempt is not a proven effect-free command or a single new directory." };
  }
  for (const command of rest) {
    const name = command[0] ?? "";
    if (readonlyCommand(command)) continue;
    if (commandExists(name)) {
      return { kind: "unknown", reason: `${name} may have effects, so the directory cannot be removed automatically.` };
    }
  }
  return { kind: "empty-directory", directory: first[1] ?? "" };
}

/** Classify the whole attempt, including a configured prefix. Unknown is the default. */
export function classifyAttempt(command: string, commandPrefix?: string): EffectPlan {
  if (commandPrefix && commandPrefix.trim()) {
    const prefix = splitSegments(commandPrefix);
    if (!prefix || classifySegments(prefix).kind !== "none") {
      return { kind: "unknown", reason: "The configured shell prefix is not a proven effect-free setup." };
    }
  }
  const segments = splitSegments(command);
  if (!segments) return { kind: "unknown", reason: "Redirections, substitutions, or other shell syntax were not classified." };
  if (segments.length === 0) return { kind: "unknown", reason: "The command is empty." };
  return classifySegments(segments);
}

export async function observeNewDirectory(cwd: string, directory: string): Promise<DirectoryProof | undefined> {
  const absolute = resolve(cwd, directory);
  const stayedInside = relative(cwd, absolute) === directory || relative(cwd, absolute) === directory.split("\\").join(sep);
  if (!stayedInside || absolute === cwd) return undefined;
  const parent = await lstat(resolve(absolute, ".."));
  if (!parent.isDirectory()) return undefined;
  try {
    await lstat(absolute);
    return undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") return undefined;
  }
  return {
    directory,
    absolute,
    parentDev: parent.dev,
    parentIno: parent.ino,
    confirmed: false,
  };
}

export async function confirmCreatedDirectory(proof: DirectoryProof): Promise<boolean> {
  const parent = await lstat(resolve(proof.absolute, ".."));
  if (parent.dev !== proof.parentDev || parent.ino !== proof.parentIno || !parent.isDirectory()) return false;
  let created;
  try {
    created = await lstat(proof.absolute);
  } catch {
    return false;
  }
  if (!created.isDirectory() || created.isSymbolicLink()) return false;
  if (created.dev !== parent.dev) return false;
  const names = await readdir(proof.absolute);
  if (names.length > 0) return false;
  if (process.platform !== "win32" && created.nlink !== 2) return false;
  proof.createdDev = created.dev;
  proof.createdIno = created.ino;
  proof.confirmed = true;
  return true;
}

export interface UndoResult {
  readonly ok: boolean;
  readonly warning?: string;
}

export async function undoEmptyDirectory(
  proof: DirectoryProof,
  remove: (absolute: string) => Promise<void> = (absolute) => rmdir(absolute),
): Promise<UndoResult> {
  if (!proof.confirmed || proof.createdDev === undefined || proof.createdIno === undefined) {
    return { ok: false, warning: "Restoration was not attempted because the new directory was not proven." };
  }
  const still = await confirmCreatedDirectory(proof);
  if (!still || proof.createdDev === undefined) {
    return { ok: false, warning: "Restoration was not attempted because the directory changed before it could be removed." };
  }
  const expectedDev = proof.createdDev;
  const expectedIno = proof.createdIno;
  const current = await lstat(proof.absolute);
  if (current.dev !== expectedDev || current.ino !== expectedIno) {
    return { ok: false, warning: "Restoration was not attempted because the directory identity changed." };
  }
  try {
    await remove(proof.absolute);
  } catch (error) {
    return {
      ok: false,
      warning: `Restoration failed: ${error instanceof Error ? error.message : "could not remove the directory"}. The original failure is unchanged.`,
    };
  }
  try {
    await lstat(proof.absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true };
  }
  return {
    ok: false,
    warning: "Restoration could not be verified: the directory is still present. The corrected command was not run.",
  };
}
