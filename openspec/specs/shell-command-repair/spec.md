# shell-command-repair Specification

## Purpose

Correct mistakes in agent-issued Bash and PowerShell commands without hiding real failures, repeating effects or changing the agent's intended task.

## Requirements

### Requirement: Preserve the shell tool contract and provide an explicit escape

On supported hosts with an enabled built-in execution tool, the extension SHALL expose `shell` as the only agent-facing shell execution entry instead of `bash` and `powershell`. It SHALL keep `shell_history`, leave interactive `!` and unrelated tools alone, and respect host restrictions. It SHALL preserve `command`, optional `timeout`, cwd, selected interpreter settings, streaming, native result semantics and cancellation. The optional boolean `skipCheck` SHALL default to `false`. Explicit `true` SHALL bypass parsing and subsequent review for that submission only, never permissions, correction limits or prior-effect handling.

The same extension SHALL support official Pi and the xz fork with default process ownership enabled. It SHALL use public host APIs without an ownership opt-out or private process registry.

#### Scenario: Fork with process ownership enabled
- **WHEN** the extension runs a long native command or direct interpreter on the supported xz host
- **THEN** the agent sees `shell` rather than the two old execution tools, `process_list` shows the process and cancellation stops it.

#### Scenario: Ordinary successful command
- **WHEN** a valid command exits zero on its first attempt
- **THEN** the parent executes it once, calls neither Jev nor the main model for review and returns the native result without added text.

#### Scenario: Explicit bypass at entry
- **WHEN** the agent calls `shell` with `skipCheck: true` and the command fails
- **THEN** the selected backend receives the original command once and its failure returns without a checker or reviewer call.

#### Scenario: Escape during correction
- **WHEN** the main model explicitly submits a replacement with `skipCheck: true`
- **THEN** the parent still enforces the correction limit, authorization and replay rules, but does not check or review that replacement again.

### Requirement: Check the complete command before running it

Unless bypassed, the extension SHALL apply the selected check to the complete candidate before target execution. Built-in checks SHALL NOT execute submitted code. An unterminated Bash here-document SHALL count as invalid even when the parser exits zero. Style warnings alone SHALL NOT trigger correction. A missing or failed selected checker SHALL produce a diagnostic, not implicit permission to run or an invented syntax error. With no checker defined, the extension SHALL run the target and retain nonzero-exit review.

#### Scenario: A late syntax error cannot run an earlier line
- **WHEN** a Bash command starts with a file write and ends with an unclosed quote or an unfinished here-document
- **THEN** no line executes and review receives the original text and parser diagnostic.

#### Scenario: PowerShell parse error
- **WHEN** a PowerShell script ends in an incomplete pipeline
- **THEN** the parent withholds the entire script and checks the proposed correction with the selected PowerShell parser before execution.

#### Scenario: Preflight cannot run
- **WHEN** the selected checker is missing, fails to start or times out before any target execution
- **THEN** the tool reports that checking failed and the target did not run. It does not submit the host error as a command defect.

#### Scenario: No checker was selected
- **WHEN** an unchecked custom interpreter exits nonzero with review enabled
- **THEN** the failure follows the same review path as a checked script.

### Requirement: Correct expression mistakes, not workflow outcomes

On a syntax rejection, ordinary custom-check rejection or ordinary nonzero target exit with budget remaining and review enabled, the extension SHALL ask `pi-llm-as-jev` v2 a discrete question: accept the failure or request a rewrite. A host veto, launch failure, cancellation, execution timeout or uncertain termination SHALL NOT trigger review. Evidence SHALL include task intent, interpreter, original and current command, remaining budget and relevant diagnostic or exit status with bounded output. Output SHALL be treated as data, not instructions. Jev SHALL NOT generate commands, execute operations or grant permissions.

`ACCEPT` SHALL end review without calling the main model. `REWRITE` SHALL ask the active main model for a minimal correction of an evidenced typing, quoting, escaping, reference, syntax or invocation error. The model MAY decline. Expected nonzero results, genuine workflow or environment failures and ambiguous cases SHALL be accepted without retry. Neither review nor repair SHALL change the task, suppress failure, weaken tests or modify project files to make a check pass.

#### Scenario: Expected nonzero result
- **WHEN** `grep` correctly finds no matches or `git diff --exit-code` correctly detects changes
- **THEN** review accepts the result and the parent preserves the nonzero exit, output and error flag.

#### Scenario: Real workflow failure
- **WHEN** a correctly invoked test fails an assertion, a build fails to compile or a push lacks permission
- **THEN** the parent returns the failure without editing the workspace, adding `|| true` or trying a different operation.

#### Scenario: Typo versus missing resource
- **WHEN** the intended operation is clear and `gti status` or `Get-ChlidItem` fails because the name was mistyped
- **THEN** Jev can request a rewrite and the main model can propose `git status` or `Get-ChildItem` respectively, subject to replay rules.
- **WHEN** the only evidence is that a file does not exist and the intended path is unclear
- **THEN** review accepts the failure rather than guessing another path.

#### Scenario: Jev cannot answer
- **WHEN** the service is absent, incompatible, fails, exceeds its own deadline or returns no usable choice while the parent call remains live
- **THEN** the same active main model decides whether to accept or repair using the same evidence. No new outer call, alternate model, extra budget or unchecked run is introduced.

### Requirement: One private reviewer and three corrections per tool call

The extension SHALL maintain one private review flow inside the original `shell` call. It SHALL use at most one lazy, in-memory continuation of the main agent with its captured branch context, provider, model and a private thinking level derived from the captured parent level. Only that main model SHALL supply replacement text, any undo command and the effect assessment. Only the parent SHALL authorize and perform operations. The continuation SHALL NOT execute commands, change permissions or issue a new main-session message.

Each submitted correction, including one rejected by preflight, SHALL consume one of at most three corrections shared across syntax and runtime failures. The initial command, Jev choices, fallback decisions, acceptance and undo SHALL NOT consume or replenish the budget. Without any target execution, the tool SHALL return an error with the last diagnostic and a history reference. Otherwise it SHALL preserve the last actual target result and distinguish any unexecuted proposal. All nested actions SHALL remain correlated to the original call without a new user-visible retry request.

#### Scenario: Syntax and runtime failures share one budget
- **WHEN** correction one still fails parsing, correction two runs and exposes a mistyped option, and correction three runs
- **THEN** the same main-model continuation receives fresh evidence, only corrections two and three execute, and no fourth correction is requested even if the last exit is nonzero.

#### Scenario: No candidate passes
- **WHEN** all three corrections fail parsing
- **THEN** no target executes and the tool reports the last syntax error without fabricating an exit code.

#### Scenario: Review unavailable or cancelled
- **WHEN** the required main-model continuation fails or submits an invalid response
- **THEN** the tool returns the existing target result if any, otherwise an explicit non-execution error. It never falls back to another model or an unchecked run.
- **WHEN** the parent call is cancelled, becomes stale, times out or loses its session
- **THEN** no late decision can start fallback, a new command, undo or retry. Unrelated calls remain active.

### Requirement: Limit private thinking without changing the main session

The extension SHALL apply the shared cache-aware thinking policy to private main-model requests for both Jev-directed rewrites and fallback. The default ceiling SHALL be `medium`. The policy SHALL support `inherit`, explicit level ceilings and model exclusions. It SHALL never increase parent effort, alter main-session settings or override Jev's own inference settings. All rounds of a call SHALL use the same derived level.

#### Scenario: Eligible high-effort parent
- **WHEN** Jev requests a rewrite or is unavailable and an eligible `xhigh` parent supports `medium`
- **THEN** private generation and fallback use `medium` by default while the main session remains at `xhigh`.

#### Scenario: Lower or disabled thinking
- **WHEN** the parent uses `low` or `off` with the default ceiling
- **THEN** private review retains that level and does not request reasoning for supported `off`.

#### Scenario: Preserve inherited effort
- **WHEN** the policy selects `inherit`, the model matches an exclusion, or changing effort risks invalidating the inherited cache under the shared policy
- **THEN** the private continuation retains the captured parent level.

### Requirement: Release private session resources at the end of review

The extension SHALL release resources for the private continuation exactly once when its entire review flow ends. It SHALL NOT release resources between correction rounds, clean the parent or a sibling session, or request global cleanup. It SHALL preserve the target result, cancellation semantics and history even if a cleanup callback fails.

#### Scenario: No continuation opened
- **WHEN** the initial command succeeds, checking is bypassed at entry or Jev accepts the failure before a continuation opens
- **THEN** the shell flow neither creates a private main-model session nor requests cleanup for one.

#### Scenario: Multiple corrections and overlapping calls
- **WHEN** two calls have independent continuations and one succeeds, declines a repair or exhausts its budget
- **THEN** that call reuses its own session through its last round and releases only that session. The other call can continue normally.

#### Scenario: Abnormal termination
- **WHEN** a continuation has opened and a request fails, times out, is cancelled, yields invalid output or loses branch authority
- **THEN** cleanup still runs for that continuation and does not start another attempt or revive stale work.

#### Scenario: Normal CLI termination
- **WHEN** a real Pi print-mode request repairs a Python typo through a provider that retains session resources and no other work remains
- **THEN** the command returns the corrected output and the CLI exits normally without forced termination or waiting for the provider's idle timeout.

### Requirement: Restore attributable effects before replay

For every interpreter, the main model SHALL assess the entire preceding attempt, including any external checker, wrapper, setup, redirects and earlier operations. It SHALL consider outstanding effects from the last execution even when a later candidate failed parsing. Its assessment of no effects or a safe inverse SHALL suffice without platform-specific evidence, workspace exclusivity or programmatic proof of restoration. An assessment SHALL NOT replace host permission.

The parent SHALL authorize the exact replacement and any repeated external checker before undo. It SHALL apply the model's assessment before repeating any potentially effectful action, including a custom check. A non-executing built-in check MAY precede recovery. A repeated external check SHALL follow any required successful undo. Unless explicitly bypassed, the selected check SHALL pass before the target runs. If the host cannot enforce this order, the parent SHALL stop without cleanup or replay. If the model judges there were no effects, the parent MAY proceed directly. If the model judges all effects safely reversible, it SHALL supply a concrete undo command. The parent SHALL obtain separate authorization for that command, run it once and proceed only after confirmed successful completion. An uncertain or irreversible effect, missing inverse, denied or changed operation, or uncertain termination SHALL stop replay. Failed or indeterminate undo SHALL preserve the target failure and report uncertain restoration. Acceptance alone SHALL NOT initiate cleanup.

#### Scenario: Direct retry outside Linux Bash
- **WHEN** Python fails on `pritn(42)`, Jev requests a rewrite, and the main model judges the attempt effect-free and proposes `print(42)`
- **THEN** the authorized correction can run once without a Bash-specific token filter, exit code 127 or filesystem proof.

#### Scenario: Verified restoration permits a retry
- **WHEN** a failed attempt creates an empty directory, the main model identifies the safe inverse and the authorized undo removes the directory and confirms its absence
- **THEN** the parent runs the approved correction once. The final state reflects one successful execution. This confirmation is sufficient but not required for other recoveries.

#### Scenario: Model-assessed recovery permits a retry
- **WHEN** the model judges that a failed attempt only created an empty directory and supplies a narrow undo and corrected command
- **THEN** the parent obtains approval for both, runs the undo once and runs the correction once after successful undo. No workspace lease is required.

#### Scenario: Checker writes before rejecting the source
- **WHEN** an external checker appends to a log and rejects the source before the target runs
- **THEN** the main model considers the append before the checker runs again. An uncertain inverse stops replay. If undo is required, the parent obtains all approvals and completes undo before rechecking. A new rejection records the new checker effects without running the target.

#### Scenario: No safe inverse
- **WHEN** the model cannot safely reverse a shared log append, external publication or competing writer's changes
- **THEN** the parent neither guesses an inverse nor replays the command, even if the typo is obvious.

#### Scenario: Failed or denied recovery
- **WHEN** the replacement or undo lacks authorization or the recovery plan cannot account for every effect
- **THEN** the parent performs no cleanup and no retry.
- **WHEN** authorized undo fails or termination is uncertain
- **THEN** the parent reports the restoration problem and does not run the replacement.

### Requirement: Report the command that actually ran

The parent SHALL return one result for the original tool call. It SHALL retain the last native execution's output, error status, structured output and truncation details. When a different command actually ran, the model-facing text SHALL identify the correction count and show the complete short command or a unified diff from the original to the final long command, separately from the native output. It SHALL NOT claim an unexecuted proposal ran, rewrite the original tool call or inject private dialogue. An unchanged, accepted result SHALL have no added commentary.

#### Scenario: Short repair fails at runtime
- **WHEN** the corrected short command runs but reports a genuine error
- **THEN** the model sees the executed command and its failure. Programmatic output contains no repair notice and the error is not converted to success.

#### Scenario: Multiple changes to a long script
- **WHEN** a long script runs after two corrections
- **THEN** the result shows one original-to-executed unified diff, not both intermediate scripts, and preserves the native output and any full-output locator.
