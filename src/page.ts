import { estimateTextTokens } from "./estimate.ts";

export const DEFAULT_HISTORY_TOKENS = 1024;

export function paginate(logicalLines: readonly string[], maxTokens = DEFAULT_HISTORY_TOKENS, offset = 1): string {
  if (!Number.isInteger(maxTokens) || maxTokens < 1) return "maxTokens must be a positive integer.";
  if (!Number.isInteger(offset) || offset < 1) {
    return "offset must be a positive integer. Line 1 is the first rendered line.";
  }
  const rendered = expandLines(logicalLines, maxTokens);
  if (rendered.length === 0) {
    return offset === 1 ? "" : "offset is past the end of the history.";
  }
  if (offset > rendered.length) {
    return `offset ${offset} is past the end (${rendered.length} rendered lines).`;
  }
  const start = offset - 1;
  let end = rendered.length;
  const footerFor = (shownEnd: number) => {
    const remainingLines = rendered.length - shownEnd;
    const remainingTokens = estimateTextTokens(rendered.slice(shownEnd).join("\n"));
    return `[Showing lines ${offset}-${shownEnd} of ${rendered.length}. ${remainingLines} lines (~${remainingTokens} tokens) remaining. Use offset=${shownEnd + 1} to continue.]`;
  };
  while (end > start) {
    const more = end < rendered.length;
    const body = rendered.slice(start, end).join("\n");
    const text = more ? `${body}\n\n${footerFor(end)}` : body;
    if (estimateTextTokens(text) <= maxTokens) return text;
    end -= 1;
  }
  return `maxTokens ${maxTokens} cannot fit one history line and its continuation notice. Raise maxTokens.`;
}

function expandLines(lines: readonly string[], budget: number): string[] {
  const sample =
    "[Showing lines 1-1 of 100000. 100000 lines (~1000000 tokens) remaining. Use offset=100000 to continue.]";
  const pieceBudget = Math.max(1, budget - estimateTextTokens(sample) - 1);
  const rendered: string[] = [];
  for (const line of lines) rendered.push(...splitCodePoints(line, pieceBudget));
  return rendered;
}

function splitCodePoints(line: string, maxTokens: number): string[] {
  if (estimateTextTokens(line) <= maxTokens) return [line];
  const parts: string[] = [];
  let current = "";
  for (const character of Array.from(line)) {
    const next = current + character;
    if (current && estimateTextTokens(next) > maxTokens) {
      parts.push(current);
      current = character;
    } else {
      current = next;
    }
  }
  if (current) parts.push(current);
  return parts;
}

export function continuationNotice(page: string): boolean {
  return page.includes("\n\n[Showing lines ");
}
