## MODIFIED Requirements

### Requirement: Record decisions with the originating call

The extension SHALL keep one session-local record per reviewed or repaired call, keyed by the original `toolCallId`. It SHALL distinguish the effective interpreter and arguments, original source, ordered checks or absence of a checker, diagnostics, Jev choices or unavailability, main-model fallback decisions, proposed corrections, effect assessments, permission outcomes, undo attempts, actual target executions and exit statuses, correction count and final disposition. Each action SHALL be distinguishable from a proposal. A model assessment or zero undo exit SHALL NOT be described as independent proof of restoration.

The record SHALL contain bounded facts and brief reasons, not full output, environment credentials, private prompts or thinking. It SHALL NOT automatically enter model context. Existing branch-local records SHALL remain readable without conversion or replay.

#### Scenario: Accepted failure
- **WHEN** Jev accepts a test failure without changes
- **THEN** the native result stays unchanged and the trace identifies the interpreter, execution, nonzero status, decision source, disposition and zero corrections.

#### Scenario: Partial recovery and exhaustion
- **WHEN** a repair fails preflight, the budget expires, authorization fails or undo fails
- **THEN** history identifies the stopping reason and does not label a rejected command as executed or an uncertain recovery as successful.

#### Scenario: Concurrent calls
- **WHEN** two commands with identical text need review at the same time
- **THEN** each retains only its own steps under its own call ID, even if they finish out of order.

#### Scenario: Main-model fallback and nested calls
- **WHEN** Jev fails and the main model proposes a correction with undo
- **THEN** one chronological trace under the original ID distinguishes the Jev failure, fallback, authorization, undo and replacement. Nested operations create no independent repair summaries.
