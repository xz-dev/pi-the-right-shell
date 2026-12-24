## MODIFIED Requirements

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

## ADDED Requirements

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
