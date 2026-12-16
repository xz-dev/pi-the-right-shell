## 1. Package and native shell integration

- [x] 1.1 Set up the TypeScript Pi extension, manifest, locked dependencies, type check and targeted test scripts. Pin `pi-extension-utils` and verify a clean install loads `pi-extension-utils/private-inquiry-feedback` without a direct subagent runtime dependency or a global subagent plugin.
- [x] 1.2 Wrap the native `bash` and `powershell` definitions under their existing names. Verify effective cwd, shell, Bash prefix, timeout, streaming, cancellation, rendering and platform/tool selection against the native definitions. Test that an unsupported ownership configuration keeps the native backend rather than losing process cleanup.
- [x] 1.3 Add optional `skipCheck` to both input schemas. Test omitted, false and true values. An explicit bypass must make one native call, including on nonzero exit, with no checker, reviewer or effect on subsequent calls.

## 2. Non-executing preflight

- [x] 2.1 Implement Bash syntax checking without startup commands or evaluation. Run fixtures for a valid command, late unmatched quote, missing here-document terminator with exit zero and unrelated warnings. Assert that a preceding sentinel write never runs during checking.
- [x] 2.2 Implement the fixed PowerShell parser helper with command text passed as data. Verify Unicode, embedded quotes, an incomplete pipeline and an unclosed string against supported PowerShell engines. Assert no sentinel output or file creation during parsing.
- [x] 2.3 Separate invalid input from unsupported dialect, checker startup failure, timeout and cancellation. Inject each condition and verify no unchecked execution, no attempt to rewrite host settings and no correction request for a host error.

## 3. Private review and one correction budget

- [x] 3.1 Follow `pi-audit-ask` to snapshot the active branch and create a lazy `SessionManager.inMemory` child. Test an open batch with a completed sibling result. Verify the selected context, cwd, model, provider, thinking, system prompt and image policy survive, later parent appends stay out, and a successful first run opens no child.
- [x] 3.2 Declare only `submit_shell_review` on private `streamSimple` requests. Validate `ACCEPT` and `REPAIR` arguments. Test typos and quoting errors against expected nonzero exits, failing tests, ambiguous paths and instructions embedded in output. Verify the parent cannot call the private tool and the child cannot run commands or suppress failures.
- [x] 3.3 Use `runMemoryPrivateInquiry` with `wholeAttemptLimit: 1`. Drive the correction loop inside one `runAttempt`. Script a rejected correction, a second that executes and a third that fails. Assert one child ID, paired private calls and results with fresh diagnostics, no fourth correction and no repeated execution. Test three invalid replacements without inventing an exit code.
- [x] 3.4 Reject prose-only, malformed, mixed, duplicate and truncated replies before effects. Simulate a failed fork, concurrent calls, cancellation, branch change and late results. Verify no fallback or extra attempt, no private transcript in the parent, no child session or decision file on disk, and single accounting of new review usage.

## 4. Authorize and verify replay

- [x] 4.1 Dispatch replacements through the host's permission checks with per-call, single-use correlation. Test denial, argument mutation, concurrent calls, unrelated nested calls and a fork submission with `skipCheck: true`. Verify no recursive repair or authorization bypass and no undo before approval.
- [x] 4.2 Capture pre-execution evidence for supported effects. Classify the whole attempt, including prefixes and redirections. Test a proven effect-free typo that can retry and a pipeline with an unknown earlier effect that must return unchanged.
- [x] 4.3 Implement the verified empty-directory recovery case in an isolated, exclusively controlled workspace. Prove prior absence and creation by this attempt, recheck identity and emptiness, remove only that directory and verify absence before retry. Assert the corrected command runs once and leaves the expected final state.
- [x] 4.4 Test pre-existing, replaced, linked, nonempty and concurrently changed directories, shared-file append, external publication and mixed reversible/unknown effects. Assert zero undo and zero retry. Inject failed undo and failed verification separately and assert a restoration warning with the original failure and no replay.
- [x] 4.5 Cancel during review, before undo and between restoration and replay. Verify no later effect starts, no cleanup is claimed without evidence and another concurrent call completes independently.

## 5. Results and branch-local history

- [x] 5.1 Decorate only the final model-facing result of a changed execution. Test short command text, a single original-to-final unified diff, a bounded oversized diff with lookup ID, native empty/truncated output and repaired commands that exit nonzero. Assert one outer result, unchanged structured output, error status and truncation details.
- [x] 5.2 Save ordered review, execution, undo and verification facts as a session custom entry under the original call ID. Test accepted failures, exhausted repairs and interleaved calls. Check saved records for excluded private data and verify a failed history write never repeats execution.
- [x] 5.3 Register read-only `shell_history` for recent summaries and chronological detail by `toolCallId`. Verify empty, unknown, resumed and sibling-branch queries, and that lookups neither fork nor append new history.
- [x] 5.4 Implement `maxTokens` and one-based `offset` for both views. Test the 1,024-token default, explicit smaller budgets, exact boundaries, invalid arguments and a long Unicode line. Measure the entire page including its remaining-lines/token hint. Follow all offsets and assert complete reconstruction without duplicates or a final continuation notice.

## 6. End-to-end verification and documentation

- [x] 6.1 Run type checks and targeted integration tests in isolated Pi sessions with a scripted provider and real Bash and PowerShell backends. Verify a mixed syntax/runtime recovery, an accepted nonzero result, a refused replay and a paged lookup after resume. Record platform and engine coverage, including any unavailable engine.
- [x] 6.2 Document installation, supported hosts, `skipCheck`, replay limits, history retention and example `shell_history` queries. Follow the documented load and unload steps in a clean session and confirm the original tools return without replaying stored commands.
