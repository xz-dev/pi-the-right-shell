## Context

This repository has no plugin runtime yet. The target is the Pi extension API, not a patch to Pi. The two contracts are [shell-command-repair](specs/shell-command-repair/spec.md) and [shell-history](specs/shell-history/spec.md).

- In [Pi 1.10.0](https://github.com/xz-dev/pi/blob/94df55f7712838246e203a21d66d312557b2f8c4/packages/coding-agent/src/core/tools/bash.ts#L421-L640), Bash and [PowerShell](https://github.com/xz-dev/pi/blob/94df55f7712838246e203a21d66d312557b2f8c4/packages/coding-agent/src/core/tools/powershell.ts#L70-L78) share one result formatter. Nonzero exits return `isError: true` and `structuredContent.exit_code`. Cancellation, timeout and unconfirmed cleanup can throw instead.
- [pi-audit-ask](https://github.com/xz-dev/pi-audit-ask/blob/fb7f48e8ca9574ecaf738149a9e3ce699cdb6b39/audit/index.ts#L94-L201) reviews inside the original tool call. Its [in-memory fork](https://github.com/xz-dev/pi-audit-ask/blob/fb7f48e8ca9574ecaf738149a9e3ce699cdb6b39/audit/fork.ts#L7-L50) keeps completed sibling results and returns a structured decision without writing a session or a result file. Adopt that pattern, not Ask's investigation tools or fresh child on retry. Retain Reflect's branch-local history pattern (decision 7).
- [shell-gate](https://github.com/e4779/pi-etc/blob/527cad20c56a9b0b382695255b5978a128c7fa5a/packages/shell-gate/index.ts#L285-L321) demonstrates preflight, but exempts identical retries. Here only an explicit flag bypasses checks. [BotNexus](https://github.com/sytone/botnexus/blob/39c10ff285be4005440407a8440865de2573b4cf/src/agent/BotNexus.Agent.Core/Tools/PowerShellPreflight.cs#L386-L403) demonstrates why the PowerShell parser is preferable to a hand-written quote scanner.

## Goals / Non-Goals

**Goals:** Keep normal calls cheap. Give the main agent one truthful result. Permit a retry only when the task is unchanged and repeating it cannot compound prior effects. Make the evidence available on demand.

**Non-Goals:** No general shell sandbox, arbitrary undo scripts, project repair, success-at-any-cost retry, background job manager, public subagent or new history database. Do not lint every style issue or recursively inspect files, nested interpreters, interactive `!` commands or unrelated tools.

## Decisions

### 1. Put one controller around the two native definitions

Register same-name tools using `createBashToolDefinition` and `createPowerShellToolDefinition` as the source of the native schema, prompt metadata, rendering and execution. Add only optional `skipCheck` to shell inputs. Respect the host's tool selection and platform support. Preserve the effective shell path, Bash prefix, cwd, timeout, signal, updates and original call correlation. Do not send plugin-only fields to the backend. Keep per-call state, not a global “repair in progress” flag.

A `tool_call` veto alone would send every correction back to the main agent. Replacing `content` in a `tool_result` hook alone can also drop `structuredContent`. Decorate the native result inside the override instead. Never call the registered name recursively to find the original implementation.

An initial call has already passed the host's tool hooks. A changed command needs its **own** permission decision. Use Pi's [nested tool dispatch](https://github.com/xz-dev/pi/blob/94df55f7712838246e203a21d66d312557b2f8c4/packages/coding-agent/docs/extensions.md#L2881-L2889) for replacement attempts. Associate the nested `tool_call` with a pending parent operation by session, `parentToolCallId`, shell and exact candidate. At re-entry, consume that single-use authorization and delegate once, without a second controller. Check the effective arguments again after hooks. Never infer authorization from a caller-supplied flag, a name or an ID prefix. Denial, mutation, a missing dispatch path or a stale parent stops the retry **before undo**. Clear pending state even if a hook rejects the call. Treat unrelated nested calls as ordinary calls.

### 2. Parse without evaluating

- Bash: use the configured Bash process in non-interactive no-exec mode (`bash --noprofile --norc -n`), feeding the command as data. Disable startup input such as `BASH_ENV` for the checker. Use a stable diagnostic locale. Treat the specific end-of-file here-document warning as invalid even with exit 0. Do not treat every stderr line as a syntax error.
- PowerShell: invoke the selected engine without profiles or interaction. A fixed helper passes the command text to `System.Management.Automation.Language.Parser.ParseInput` and returns parse errors with locations. Never interpolate the command into the helper or invoke the returned AST.
- Keep host prefixes separate from editable input. Check the effective script with the matching dialect. Never rewrite a configured prefix or guess Bash syntax for a different custom shell. A broken checker, unsupported dialect or invalid host setup is a check failure, not a repair request. Only an explicit bypass permits unchecked execution.

A parser does not establish intent. ShellCheck and PSScriptAnalyzer style findings are not reasons to fork. This avoids spending model calls on intentional one-liners.

### 3. Review in one private in-memory session per shell call

**Capture the active branch.** At admission, freeze the session and branch identity, cwd, effective system prompt, image policy, provider, model and thinking level. Keep the active ancestry through the captured leaf, including any completed sibling results. Do not wait for the open batch or drop it. On the first review only, give `SessionManager.inMemory` an isolated copy of that ancestry. The child has its own session ID. Later parent appends cannot change its evidence, and private turns never enter the parent. If the snapshot or model is unavailable, follow the failure path in decision 4 rather than starting an empty session.

**Use one inquiry.** Call [`runMemoryPrivateInquiry`](https://github.com/xz-dev/pi-extension-utils/blob/0aae12b67e2fbace830a1ce17cb232b66367b080/src/private-inquiry-feedback.ts#L16-L43) from `pi-extension-utils/private-inquiry-feedback` with `wholeAttemptLimit: 1`, the cancellation signal and a currentness check. The plugin owns the child and the entire correction loop inside `runAttempt`. Ask creates a new child for each whole retry. A second whole attempt here could forget prior effects and repeat a command. Use no investigation rounds, finalization window or separate retry budget. The plugin neither imports nor pins the file-based subagent runtime directly.

**Expose one private decision tool.** Use `ctx.modelRegistry.streamSimple` with the captured model and thinking level, child session ID, signal and `maxRetries: 0`. As in Ask, convert the child's effective context with `convertToLlm`, apply the image policy and supply the captured system prompt separately. Exclude inherited system/tool declarations. Declare only `submit_shell_review` on this request, never via `pi.registerTool`. Supply the shell, original and current command, remaining budget, diagnostic or exit status and bounded output as evidence, not instructions. Do not expose shell tools, rollback, helpers or `shell_history` to the reviewer.

**Validate and return feedback.** Only a completed response containing exactly one `submit_shell_review` call with valid arguments from decision 4 can produce a decision. Reject prose-only, mixed, duplicate, unknown, truncated or malformed submissions without dispatching them. The parent performs all checks, authorization, undo and execution. If another review is needed, append the reviewer's assistant call and a matching private `toolResult` carrying the new diagnostic or execution outcome to the same child. Match the private call ID, not the outer shell ID. A terminal decision needs no acknowledgement request.

**Stop cleanly.** Recheck ownership and cancellation after awaits and before effects. Abort only the relevant stream and native execution, ignore late decisions and release the in-memory state when the call settles. Count the child's own model usage once, excluding inherited messages. Persist only the parent-owned trace from decision 7.

### 4. Distinguish a valid failure from a command defect

Keep `original`, `candidate`, `lastExecuted` with its native result, and a single correction count. Only the parent runs a command. Validate `submit_shell_review` arguments by `action`. Require a short `reason` for both actions. Only `REPAIR` takes a nonempty `command` and optional boolean `skipCheck`.

| Action | Meaning |
| --- | --- |
| `ACCEPT` | The command answered the question, failed for a real reason, or the evidence is insufficient. Return the current result. Before any execution, return the parse diagnostic instead. |
| `REPAIR` | Correct only the expression mistake. Never replace the requested operation, change its target on speculation, install dependencies, suppress errors or change tests. |

1. An explicit entry bypass delegates once and returns. Otherwise preflight the current candidate. Invalid input goes to the child without running any part of it.
2. Execute an approved candidate and retain its native result. Exit 0 ends the call. Review an ordinary nonzero `exit_code` while budget remains. Never parse a localized status line to infer an exit code. Abort, timeout, permission denial, host errors and uncertain termination are not command typos.
3. On `REPAIR`, charge one of three slots, including candidates that fail parsing. Recheck the candidate, authorization and replay conditions before execution. A private `skipCheck` skips only preflight and subsequent review of this submission. An identical checked submission cannot escape a rejection. Malformed decisions stop safely rather than opening another retry loop.
4. The last correction can still run. There is no fourth proposal. At most four normal executions are possible (original plus three). An unavailable reviewer never turns an invalid input into a run. Keep the last actual result if a subsequent proposal cannot run. Without any execution, return `isError: true`, a diagnostic and a history reference, not a fictional shell exit.

Example: a missing quote consumes correction 1. The corrected command runs and exposes a misspelled flag. Correction 2 fixes the flag. A failing assertion is then accepted. The caller receives the assertion failure, not the earlier syntax error or an artificial success.

### 5. Separate permission to repair from permission to replay

Before running an attempt, gather only the evidence the parent can reliably verify for that operation. Do not snapshot an entire project. Classify the **whole attempt**, including preceding commands, redirections, expansions, wrappers and configured setup. A typo in the final command proves nothing about the earlier commands. Default to unknown. The fork can identify a defect but cannot grant itself replay authority or supply an executable rollback script.

| Parent evidence | Allowed action |
| --- | --- |
| No previous execution or positive evidence of no effects | Run the approved replacement. |
| All effects attributable, permission to undo, trustworthy before-state and safe inverse | Validate the entire recovery plan first. Undo in reverse order, verify restoration, then run the approved replacement once. |
| Any unknown, irreversible, concurrently changed or unauthorized effect | Do not start undo. Return the prior result. |
| Undo or verification fails | Stop immediately. Report affected state and retain the initial failure. Never assume restoration. |

Use narrow, evidence-backed cases rather than accepting a general model assertion. For example, an isolated `mkdir temporary-output && gti status` can qualify only with proof of prior absence, creation by this attempt, exclusive control, unchanged directory identity, emptiness and no other effects. Remove only that empty directory, never recursively, and verify absence. A pre/post existence check alone is not proof. An untracked append to a shared log, an external publication or any competing writer rules out automatic undo. Do not attempt partial cleanup when an effect is already known to be irreversible. No global Git reset, stash or blanket restore. Once the original operation is accepted there is no retry and no undo.

### 6. Separate feedback from native output

Keep the original assistant call and return one final result. Prefix `content` only when a changed command ran, using a separate labeled text block before native output. Leave `structuredContent.output`, `exit_code`, timing, `details`, full-output location, truncation notices and `isError` intact. Do not send an extra user message or wake the agent. A rollback failure is an explicit exception to silent pass-through: state that restoration is unconfirmed. Never attribute a rejected candidate's text to an execution.

Proposed display default: show the entire final command when it is at most 256 estimated tokens. Otherwise use the `diff` package's unified patch with three context lines from the original to the last executed version. Bound an unusually large patch preview to 1,024 estimated tokens and refer to `shell_history` by call ID for the remainder. This budget limits the notice, not the native output. No change means no extra model-facing text, including accepted nonzero exits.

### 7. Store a trace, page it on demand

Append one versioned `pi-the-right-shell` custom entry for a reviewed call via `pi.appendEntry`, keyed by `toolCallId`. Persist ordered facts and bounded reasons, not thinking or full stdout/stderr. Redact known secrets in stored diagnostics and command excerpts. Do not query private child transcripts. Reconstruct only from `ctx.sessionManager.getBranch()` as [Reflect does](https://github.com/xz-dev/pi-reflect-watchdog/blob/072b09337b0188f8a3ad1672be29cb8e54fc96a8/src/watchdog.ts#L755-L769). History is evidence, never permission to re-execute. A storage problem must not cause another shell attempt.

`shell_history({ toolCallId?, maxTokens?, offset? })` lists recent calls or renders one chronological trace. Number rendered lines from 1. Use Pi's `estimateTextTokens` (`@earendil-works/pi-ai/utils/estimate`), not a provider request. For the same budget, wrap oversized logical lines at deterministic Unicode boundaries before numbering. Reserve space for the footer and measure the complete page, shrinking it until it fits. Return a validation diagnostic if even one segment and the required footer cannot fit. Count the unreturned text only when reporting remaining tokens. Example:

```text
[Showing lines 1-32 of 128. 96 lines (~2,850 tokens) remaining. Use offset=33 to continue.]
```

Omit the footer on the last page. Continue with the same ID and budget. Offsets refer to the current rendering, not a durable snapshot across branch changes or new entries.

## Risks / Trade-offs

- [Unexpected side effects] → Require affirmative evidence. Prefer an unrepaired failure to duplicating or destroying work. A general shell command is not a transaction.
- [Host differences] → Same-name registration does not inherit all settings or private process ownership automatically. [Pi's session](https://github.com/xz-dev/pi/blob/94df55f7712838246e203a21d66d312557b2f8c4/packages/coding-agent/src/core/agent-session.ts#L5275-L5292) injects a registry and checks built-in identity for background policy. Test the installed host. Do not silently replace an owned backend with an unmanaged one, enable disabled tools, or claim background parity. Leave unsupported configurations on the native tools and identify the limitation.
- [Cost and disclosure] → Only failures start review. Keep diagnostics bounded. Estimates vary by language and tokenizer. History follows session retention and is not a secret store.

## Apply decisions

- The session process registry is not on the extension API. Wrapping is installed only when `PI_NO_PROCESS_OWNERSHIP=1`, the same opt-out the host uses to build the unmanaged shell backend. Any other value leaves both native tools in place, including when `process_list` was filtered out of the tool list while ownership is still on.
- Tests run with `node --test` and `tsx`, the runner `pi-extension-utils` uses for its private-inquiry core tests. `npm` 10's arborist throws `edgesOut` when Vitest is added beside the pinned git dependency, so Vitest is not a dependency.
- PowerShell command text is passed only in `PI_RIGHT_SHELL_PARSE_INPUT`. The fixed helper calls `Parser.ParseInput` and does not interpolate the command.
- Automatic undo is only the empty `mkdir <relative-directory>` case, optionally followed by commands that are read-only or absent from `PATH`. Any redirection, substitution, prefix with effects, or other writer stays unknown and is not replayed.
- Pi's extension loader rewrites `@earendil-works/pi-ai/*` subpaths, so the extension loads `dist/utils/estimate.js` from the installed package and uses that `estimateTextTokens`. The fallback ratio is the same function's `length / 3.5` ceiling.
- Strict OpenSpec validation warns when a requirement body exceeds 500 characters. The delta requirement paragraphs were tightened to that limit. The scenarios and the obligations they state are unchanged.

## Migration Plan

Load the new extension in an isolated Pi session first. Exercise both native success and guarded failure paths before making it available to normal sessions. Unload and reload Pi to restore native definitions. No data migration or replay is needed. Existing custom entries stay inert. Unloading does not undo executed commands.
