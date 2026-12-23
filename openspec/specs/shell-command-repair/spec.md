# shell-command-repair Specification

## Purpose

Correct mistakes in agent-issued Bash and PowerShell commands without hiding real failures, repeating effects or changing the agent's intended task.

## Requirements

### Requirement: Preserve the shell tool contract and provide an explicit escape

The extension SHALL replace agent-facing `bash` and `powershell` under their original names where supported. It SHALL preserve `command`, optional `timeout`, working directory, selected shell, native execution settings, streaming and cancellation. Optional boolean `skipCheck` SHALL default to `false`. Explicit `true` SHALL bypass syntax checking, private review and further correction for that submission only, not permission checks or replay protection, and SHALL NOT change later calls.

The extension SHALL work on official Pi and on supported xz builds with process ownership enabled by default. It SHALL NOT require users to disable ownership or supply a private process registry.

#### Scenario: Default process tracking on the fork
- **WHEN** the extension wraps an active built-in Bash on a supported xz host and starts a long command
- **THEN** `process_list` can observe the command and the host can cancel it.

#### Scenario: Ordinary successful command
- **WHEN** a valid command passes preflight and exits zero
- **THEN** the parent executes it once, starts no fork and returns the native result without added text.

#### Scenario: Explicit bypass at entry
- **WHEN** the agent calls either tool with `skipCheck: true` and the command fails
- **THEN** the native shell receives the original command once and its failure returns without a parser or reviewer call.

#### Scenario: Escape during correction
- **WHEN** the private reviewer explicitly submits a replacement with `skipCheck: true`
- **THEN** the parent still enforces the correction limit, authorization and replay rules, but does not check or review that replacement again.

### Requirement: Check the complete command before running it

For each checked submission, the extension SHALL use the target shell's non-executing syntax check before running any part of the command. It SHALL treat an unterminated Bash here-document as invalid even when the parser exits zero. Style warnings alone SHALL NOT trigger correction. An unavailable or failed checker SHALL produce a diagnostic, not implicit permission to run or an invented syntax error.

#### Scenario: A late syntax error cannot run an earlier line
- **WHEN** a Bash command starts with a file write and ends with an unclosed quote or an unfinished here-document
- **THEN** no line executes and the private reviewer receives the original text and parser diagnostic.

#### Scenario: PowerShell parse error
- **WHEN** a PowerShell script ends in an incomplete pipeline
- **THEN** the parent withholds the entire script and checks the proposed correction with the selected PowerShell parser before execution.

#### Scenario: Preflight cannot run
- **WHEN** the selected checker is missing, fails to start or times out before any execution
- **THEN** the tool reports that checking failed and nothing ran. It does not send the host error to the fork as a command defect.

### Requirement: Correct expression mistakes, not workflow outcomes

A checked nonzero exit with budget left SHALL be reviewed against the intent, command, status and output. The review SHALL `ACCEPT` the result or `REPAIR` only an evidenced typing, quoting, escaping, reference, syntax or invocation error. Expected nonzero results, real failures and ambiguous cases SHALL be accepted without retry. Review SHALL NOT change the task, hide a failure, weaken tests or edit the project so a check passes.

#### Scenario: Expected nonzero result
- **WHEN** `grep` correctly finds no matches or `git diff --exit-code` correctly detects changes
- **THEN** the reviewer accepts the result and the parent preserves the nonzero exit, output and error flag.

#### Scenario: Real workflow failure
- **WHEN** a correctly invoked test fails an assertion, a build fails to compile or a push lacks permission
- **THEN** the parent returns the failure without editing the workspace, adding `|| true` or trying a different operation.

#### Scenario: Typo versus missing resource
- **WHEN** the intended operation is clear and `gti status` or `Get-ChlidItem` fails because the name was mistyped
- **THEN** the reviewer can propose `git status` or `Get-ChildItem` respectively, subject to the replay rules.
- **WHEN** the only evidence is that a file does not exist and the intended path is unclear
- **THEN** the reviewer accepts the failure rather than guessing another path.

### Requirement: One private reviewer per tool call

The extension SHALL open a private fork only when needed, using the parent's captured context, provider, model and thinking level, plus the current command and evidence. One fork SHALL handle later decisions for that call. Only the parent SHALL authorize and run commands. The fork SHALL NOT execute, roll back, change permissions or post to the main session.

#### Scenario: Review unavailable or cancelled
- **WHEN** private setup or review fails
- **THEN** the tool returns the existing execution result if any, otherwise an explicit non-execution error. It never falls back to another model or an unchecked run.
- **WHEN** the call is cancelled, becomes stale, times out or loses its session
- **THEN** no late decision can start a new command, undo or retry. Unrelated calls remain active.

### Requirement: Three corrections per tool call

Each submitted correction, including a preflight rejection, SHALL use one of at most three corrections shared by syntax and runtime failures. The initial command, `ACCEPT`, verification and undo SHALL NOT use or refill that budget. Exhaustion SHALL stop further changes. With no execution, the tool SHALL return an error, the last diagnostic and a history reference, and SHALL NOT invent an exit code. With an execution, it SHALL keep that result and identify a rejected candidate that did not run.

#### Scenario: Syntax and runtime failures share one budget
- **WHEN** correction one still fails parsing, correction two runs and exposes a mistyped option, and correction three runs
- **THEN** the same fork receives the successive diagnostics, only corrections two and three execute, and no fourth correction is requested even if the last exit is nonzero.

#### Scenario: No candidate passes
- **WHEN** all three corrections fail parsing
- **THEN** no shell command executes and the tool reports the last syntax error without fabricating an exit code.

### Requirement: Restore attributable effects before replay

The parent SHALL authorize the replacement and verify that replay is safe. With no prior effects it may run directly. Otherwise it SHALL prove every effect belongs to that attempt, is reversible and can be undone without touching other work, then undo and verify before running the correction. A reviewer's assertion alone SHALL NOT authorize undo or replay.

#### Scenario: Verified restoration permits a retry
- **WHEN** an attempt creates a new empty directory and then fails on a typo, and the parent can prove exclusive ownership of that directory and absence of other effects
- **THEN** the parent removes only that directory, verifies the prior state and runs the checked correction once. The final state reflects a single successful execution.

### Requirement: Stop when replay is not safe

If any effect is irreversible, unknown or contested, the tool SHALL return the original failure and SHALL NOT undo or replay. If undo fails or cannot be verified, it SHALL stop, keep the original failure and report the uncertain restoration. An accepted nonzero result does not require rollback.

#### Scenario: No safe inverse
- **WHEN** a prior step appended to a shared log with no reliable baseline, published externally or left an object another writer has changed
- **THEN** the parent neither guesses an inverse nor replays the command, even if the typo is obvious.

#### Scenario: Failed or denied recovery
- **WHEN** the corrected command lacks authorization or the recovery plan cannot account for every effect
- **THEN** the parent performs no cleanup and no retry.
- **WHEN** authorized undo fails or its verification disagrees with the captured state
- **THEN** the parent reports the restoration problem and does not run the replacement.

### Requirement: Report the command that actually ran

The parent SHALL return one result and keep the last native output, error status, structured output and truncation. When a different command ran, the text SHALL name the correction count and show the short command or one original-to-final diff, separate from native output. It SHALL NOT claim an unrun proposal ran, rewrite the original call or inject private dialogue. An unchanged result SHALL add no commentary.

#### Scenario: Short repair fails at runtime
- **WHEN** the corrected short command runs but reports a genuine error
- **THEN** the model sees the executed command and its failure. Programmatic output contains no repair notice and the error is not converted to success.

#### Scenario: Multiple changes to a long script
- **WHEN** a long script runs after two corrections
- **THEN** the result shows one original-to-executed unified diff, not both intermediate scripts, and preserves the native output and any full-output locator.
