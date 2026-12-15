import { convertToLlm, SessionManager, type SessionEntry } from "@earendil-works/pi-coding-agent";

export interface ReviewAnchor {
  readonly cwd: string;
  readonly parentSession: string | undefined;
  readonly sessionId: string;
  readonly leafId: string | undefined;
  readonly entries: SessionEntry[];
}

type AnchorSource = {
  getCwd(): string;
  getSessionFile(): string | undefined;
  getSessionId(): string;
  getBranch(): SessionEntry[];
};

/** Freeze the active ancestry, including completed sibling results in the open batch. */
export function captureReviewAnchor(parent: AnchorSource): ReviewAnchor {
  const entries = structuredClone(parent.getBranch());
  return {
    cwd: parent.getCwd(),
    parentSession: parent.getSessionFile(),
    sessionId: parent.getSessionId(),
    leafId: entries.at(-1)?.id,
    entries,
  };
}

export function createPrivateFork(anchor: ReviewAnchor): SessionManager {
  return SessionManager.inMemory(anchor.cwd, { parentSession: anchor.parentSession }, structuredClone(anchor.entries));
}

export function branchStillCurrent(parent: AnchorSource, anchor: ReviewAnchor): boolean {
  return parent.getSessionId() === anchor.sessionId && parent.getBranch().some((entry) => entry.id === anchor.leafId);
}

export function reviewMessages(child: SessionManager, blockImages: boolean) {
  const messages = convertToLlm(child.buildSessionContext().messages).filter((message) => message.role !== "system");
  if (!blockImages) return messages;
  return messages.map((message) => {
    if ((message.role !== "user" && message.role !== "toolResult") || !Array.isArray(message.content)) return message;
    return {
      ...message,
      content: message.content.map((part) =>
        part.type === "image" ? { type: "text" as const, text: "Image reading is disabled." } : part,
      ),
    };
  });
}
