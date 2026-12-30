# shell-history Specification

## Purpose

Let an agent inspect how a shell call was reviewed or repaired without placing the whole investigation in its normal conversation.

## Requirements

### Requirement: Record decisions with the originating call

The extension SHALL keep one session-local record per reviewed or repaired call, keyed by the original `toolCallId`. It SHALL distinguish the effective interpreter and arguments, original source, ordered checks or absence of a checker, diagnostics, agent decisions, proposed corrections, effect assessments, permission outcomes, ordered undo attempts, actual target executions and exit statuses, correction count and final disposition. Each action SHALL be distinguishable from a proposal. A model assessment or zero undo exit SHALL NOT be described as independent proof of restoration.

The record SHALL contain bounded facts and brief reasons, not full output, environment credentials, private prompts or thinking. It SHALL NOT automatically enter model context. Existing branch-local records SHALL remain readable without conversion or replay.

#### Scenario: Accepted failure
- **WHEN** Jev or the active agent accepts a test failure without changes
- **THEN** the native result stays unchanged and the trace identifies the interpreter, execution, nonzero status, decision source, disposition and zero corrections.

#### Scenario: Partial recovery and exhaustion
- **WHEN** a repair fails preflight, the budget expires, authorization fails or undo fails
- **THEN** history identifies the stopping reason and does not label a rejected command as executed or an uncertain recovery as successful.

#### Scenario: Concurrent calls
- **WHEN** two commands with identical text need review at the same time
- **THEN** each retains only its own steps under its own call ID, even if they finish out of order.

#### Scenario: Ordered recovery and nested calls
- **WHEN** the agent proposes a correction with multiple undo steps
- **THEN** one chronological trace under the original ID distinguishes the proposal, authorization, each executed undo step and its status, and any replacement execution. Nested operations create no independent repair summaries.

### Requirement: Query the current branch on demand

The read-only `shell_history` tool SHALL return recent summaries, newest first, when `toolCallId` is omitted. Each summary SHALL supply a usable call ID, shell, outcome and correction count. With `toolCallId`, it SHALL expose that call's recorded steps in chronological order. Both modes SHALL use only the current session branch, including after resuming a persisted session. Queries SHALL NOT trigger shell execution, repair or new history entries.

#### Scenario: Follow a summary
- **WHEN** the agent calls `shell_history` without arguments and then requests one listed `toolCallId`
- **THEN** it can read that call's complete recorded sequence across pages without seeing other calls in the detail view.

#### Scenario: Resume or navigate
- **WHEN** the branch is resumed or switched
- **THEN** ancestor records remain available, but a call only on a sibling branch is indistinguishable from an unknown ID. An empty branch returns an empty-history indication.

### Requirement: Bound and resume both kinds of output

`shell_history` SHALL accept optional positive integer `maxTokens` (default `1024` estimated tokens) and `offset` (default `1`, one-based rendered line). The budget SHALL cover the entire model-facing page, including headings and the continuation notice. If content remains, the notice SHALL report the displayed range, remaining lines, estimated tokens remaining and the next `offset`. A complete page SHALL omit the notice. A single oversized line SHALL be readable in consecutive segments. For unchanged query data and the same budget, following the supplied offsets SHALL neither lose nor repeat content.

#### Scenario: Default budget and explicit page size
- **WHEN** either a list or detail query exceeds its default budget
- **THEN** the page including its notice fits 1,024 estimated tokens and names the next offset. A new query with `maxTokens: 512` uses the smaller budget.

#### Scenario: One very long command
- **WHEN** a single command exceeds a page and contains non-ASCII characters
- **THEN** successive pages make progress without splitting Unicode code points. The final page contains the last segment and no continuation notice.

#### Scenario: Invalid request
- **WHEN** an argument is malformed, the offset exceeds the available range or the budget cannot fit any content plus a required notice
- **THEN** the tool returns a concise actionable diagnostic instead of an unbounded dump or a non-advancing continuation.
