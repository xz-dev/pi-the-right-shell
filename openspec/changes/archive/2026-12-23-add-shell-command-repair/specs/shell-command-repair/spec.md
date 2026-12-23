## Purpose

Correct mistakes in agent-issued Bash and PowerShell commands without hiding real failures, repeating effects or changing the agent's intended task.

## ADDED Requirements

### Requirement: Preserve the shell tool contract and provide an explicit escape

The extension SHALL replace the agent-facing `bash` and `powershell` tools under their original names where supported. It SHALL preserve `command`, optional `timeout`, the working directory, selected shell, native execution settings, streaming and cancellation. The optional boolean `skipCheck` SHALL default to `false`. Explicit `true` SHALL bypass syntax checking, private review and further correction for that submission, not the host's permission checks or protection against replaying earlier effects. It SHALL NOT change the default for later calls.

The same extension SHALL support official Pi and the xz fork with default process ownership enabled. It SHALL use the host's public tool APIs without requiring an ownership opt-out or a private process registry.

#### Scenario: Fork with process ownership enabled
- **WHEN** the extension loads on a supported xz host with default process ownership and runs a long Bash command
- **THEN** the wrapped tool exposes `skipCheck`, the command is visible to `process_list`, and cancellation stops it.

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

A checked command with a nonzero exit and remaining correction budget SHALL receive a private review against the original intent, command, exit status and relevant output. The review SHALL choose `ACCEPT` to return an existing result or `REPAIR` to propose a minimal correction of an evidenced typing, quoting, escaping, reference, syntax or invocation error. Expected nonzero results, genuine workflow or environment failures and ambiguous cases SHALL be accepted without retry. Neither review nor repair SHALL change the task, suppress failure, weaken tests or modify project files to make a check pass.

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

### Requirement: One private reviewer and three corrections per tool call

The extension SHALL start a private fork only when needed. It SHALL use the parent's captured context, provider, model and thinking level, explicitly supplying the current command and evidence. One fork SHALL handle subsequent decisions for that call. Only the parent SHALL authorize and perform shell operations. The fork SHALL NOT execute commands, perform rollback, change permissions or issue a new main-session message.

Each submitted correction, including one rejected by preflight, SHALL consume one of at most three corrections shared across syntax and runtime failures. The initial command, `ACCEPT`, verification and undo SHALL NOT replenish or consume that budget. Exhaustion SHALL stop further changes. Without an execution, the tool SHALL return an error with the last diagnostic and a history reference. With an execution, it SHALL preserve the last actual result and distinguish any rejected, unexecuted candidate.

#### Scenario: Syntax and runtime failures share one budget
- **WHEN** correction one still fails parsing, correction two runs and exposes a mistyped option, and correction three runs
- **THEN** the same fork receives the successive diagnostics, only corrections two and three execute, and no fourth correction is requested even if the last exit is nonzero.

#### Scenario: No candidate passes
- **WHEN** all three corrections fail parsing
- **THEN** no shell command executes and the tool reports the last syntax error without fabricating an exit code.

#### Scenario: Review unavailable or cancelled
- **WHEN** private setup or review fails
- **THEN** the tool returns the existing execution result if any, otherwise an explicit non-execution error. It never falls back to another model or an unchecked run.
- **WHEN** the call is cancelled, becomes stale, times out or loses its session
- **THEN** no late decision can start a new command, undo or retry. Unrelated calls remain active.

### Requirement: Restore attributable effects before replay

The parent SHALL authorize the actual replacement and verify that replay is safe. If the previous attempt had no effects, it can proceed directly. Otherwise the parent SHALL first establish that **all** effects are attributable to that attempt, reversible and safe to undo without touching other work. It SHALL undo those effects and verify restoration before executing the corrected command. A reviewer's assertion alone SHALL NOT authorize undo or replay.

If any effect is irreversible, unknown or contested, the tool SHALL return the original failure without attempting undo or replay. If undo starts but fails or cannot be verified, the tool SHALL stop, retain the original failure and explicitly report the uncertain restoration state. No rollback is required merely because an accepted result was nonzero.

#### Scenario: Verified restoration permits a retry
- **WHEN** an attempt creates a new empty directory and then fails on a typo, and the parent can prove exclusive ownership of that directory and absence of other effects
- **THEN** the parent removes only that directory, verifies the prior state and runs the checked correction once. The final state reflects a single successful execution.

#### Scenario: No safe inverse
- **WHEN** a prior step appended to a shared log with no reliable baseline, published externally or left an object another writer has changed
- **THEN** the parent neither guesses an inverse nor replays the command, even if the typo is obvious.

#### Scenario: Failed or denied recovery
- **WHEN** the corrected command lacks authorization or the recovery plan cannot account for every effect
- **THEN** the parent performs no cleanup and no retry.
- **WHEN** authorized undo fails or its verification disagrees with the captured state
- **THEN** the parent reports the restoration problem and does not run the replacement.

### Requirement: Report the command that actually ran

The parent SHALL return one result for the original tool call. It SHALL retain the last native execution's output, error status, structured output and truncation details. When a different command actually ran, the model-facing text SHALL identify the correction count and show the complete short command or a unified diff from the original to the final long command, separately from the native output. It SHALL NOT claim an unexecuted proposal ran, rewrite the original tool call or inject private dialogue. An unchanged, accepted result SHALL have no added commentary.

#### Scenario: Short repair fails at runtime
- **WHEN** the corrected short command runs but reports a genuine error
- **THEN** the model sees the executed command and its failure. Programmatic output contains no repair notice and the error is not converted to success.

#### Scenario: Multiple changes to a long script
- **WHEN** a long script runs after two corrections
- **THEN** the result shows one original-to-executed unified diff, not both intermediate scripts, and preserves the native output and any full-output locator.
