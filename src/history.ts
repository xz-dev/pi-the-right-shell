export const HISTORY_TYPE = "pi-the-right-shell";
export const HISTORY_VERSION = 1;

export type HistoryStep =
  | { readonly kind: "check"; readonly valid: boolean; readonly diagnostic?: string }
  | { readonly kind: "proposal"; readonly command: string; readonly reason: string; readonly executed: false }
  | { readonly kind: "decision"; readonly action: "ACCEPT" | "REPAIR"; readonly reason: string }
  | { readonly kind: "execution"; readonly command: string; readonly exitCode: number | null }
  | { readonly kind: "replay"; readonly allowed: boolean; readonly reason: string }
  | { readonly kind: "undo"; readonly directory: string; readonly verified: boolean; readonly detail: string }
  | { readonly kind: "disposition"; readonly outcome: string };

export interface HistoryRecord {
  readonly version: typeof HISTORY_VERSION;
  readonly toolCallId: string;
  readonly shell: "bash" | "powershell";
  readonly originalCommand: string;
  readonly correctionCount: number;
  readonly disposition: string;
  readonly steps: readonly HistoryStep[];
}

const SECRET =
  /AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._~+/-]+=*/gi;

export function redact(text: string, limit = 500): string {
  const cleaned = text
    .replace(SECRET, "[redacted]")
    .replace(/(api[_-]?key|secret|token|password)\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/gi, "$1=[redacted]");
  return cleaned.length > limit ? `${cleaned.slice(0, limit)}…` : cleaned;
}

export function isHistoryRecord(value: unknown): value is HistoryRecord {
  if (!value || typeof value !== "object") return false;
  const record = value as HistoryRecord;
  return record.version === HISTORY_VERSION && typeof record.toolCallId === "string" && Array.isArray(record.steps);
}

export interface BranchEntry {
  readonly type: string;
  readonly customType?: string;
  readonly data?: unknown;
}

export function historyOnBranch(branch: readonly BranchEntry[]): HistoryRecord[] {
  const records: HistoryRecord[] = [];
  for (const entry of branch) {
    if (entry.type === "custom" && entry.customType === HISTORY_TYPE && isHistoryRecord(entry.data)) {
      records.push(entry.data);
    }
  }
  return records;
}
