# shell-history Specification

## Purpose

Let an agent inspect how a shell call was reviewed or repaired without placing the whole investigation in its normal conversation.

## Requirements

### Requirement: Record decisions with the originating call

The extension SHALL keep a session-local record per reviewed or repaired call, keyed by the original `toolCallId`. It SHALL record the shell, original command, checks, proposals, decisions, reasons, executions, exit statuses, replay, undo, verification, correction count and disposition. A proposal SHALL differ from a command that ran. Records SHALL NOT enter model context or store full output, credentials, private prompts or thinking.

#### Scenario: Accepted failure
- **WHEN** the reviewer accepts a test failure without making changes
- **THEN** the tool result stays native and the record shows one execution, the nonzero status, the reason for acceptance and zero corrections.

#### Scenario: Partial recovery and exhaustion
- **WHEN** a repair is rejected by preflight, replay is refused or undo cannot be verified
- **THEN** history identifies the stopping reason and does not label any rejected command as executed or an unverified rollback as successful.

#### Scenario: Concurrent calls
- **WHEN** two commands with identical text need review at the same time
- **THEN** each retains only its own steps under its own call ID, even if they finish out of order.

### Requirement: Query the current branch on demand

The read-only `shell_history` tool SHALL return recent summaries, newest first, when `toolCallId` is omitted. Each summary SHALL supply a usable call ID, shell, outcome and correction count. With `toolCallId`, it SHALL expose that call's recorded steps in chronological order. Both modes SHALL use only the current session branch, including after resuming a persisted session. Queries SHALL NOT trigger shell execution, repair or new history entries.

#### Scenario: Follow a summary
- **WHEN** the agent calls `shell_history` without arguments and then requests one listed `toolCallId`
- **THEN** it can read that call's complete recorded sequence across pages without seeing other calls in the detail view.

#### Scenario: Resume or navigate
- **WHEN** the branch is resumed or switched
- **THEN** ancestor records remain available, but a call only on a sibling branch is indistinguishable from an unknown ID. An empty branch returns an empty-history indication.

### Requirement: Bound and resume both kinds of output

`shell_history` SHALL accept optional `maxTokens` (default 1024 estimated tokens) and one-based `offset` (default 1). The budget SHALL cover the page, including the continuation notice. Remaining content SHALL name the range, lines left, tokens left and the next offset. A finished page SHALL omit the notice. A long line SHALL split on Unicode code points. Following offsets SHALL neither drop nor repeat content.

#### Scenario: Default budget and explicit page size
- **WHEN** either a list or detail query exceeds its default budget
- **THEN** the page including its notice fits 1,024 estimated tokens and names the next offset. A new query with `maxTokens: 512` uses the smaller budget.

#### Scenario: One very long command
- **WHEN** a single command exceeds a page and contains non-ASCII characters
- **THEN** successive pages make progress without splitting Unicode code points. The final page contains the last segment and no continuation notice.

#### Scenario: Invalid request
- **WHEN** an argument is malformed, the offset exceeds the available range or the budget cannot fit any content plus a required notice
- **THEN** the tool returns a concise actionable diagnostic instead of an unbounded dump or a non-advancing continuation.
