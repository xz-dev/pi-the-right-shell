## Context

The original [repair design](../archive/2026-12-23-add-shell-command-repair/design.md), decisions 1 and 3–7, keeps retries inside the open tool call. `index.ts` already owns the budget, last real result and trace. `src/review.ts` captures the active model and branch. `src/permissions.ts` correlates nested dispatch with the parent. Keep those boundaries. Change the interpreter, who answers the first question, and how the parent obtains a recovery plan.

## Goals / Non-Goals

**Goals:** one visible execution tool, no outer shell for scripts, cheap success, one truthful result even after failed recovery. Use the existing Jev service and the active main model for distinct jobs.

**Non-goals:** no public retry API, additional agent turn, separate model selection, recursive repair of helper commands, language guessing inside argv, automatic runtime installation, transaction engine or changes to Pi or Jev.

## Decisions

### 1. Resolve the invocation once

Replace only enabled built-in execution entries with `shell` through public tool registration and selection. Preserve unrelated tools. Do not silently displace an unrelated `shell` provider, enable a disabled execution environment or trade away process ownership. Leave unsupported hosts on their original tools with a diagnostic. Reuse native definitions for the default path. For direct programs use the host-supported execution scope and native output handling, with the same cwd, signal, timeout and streaming contract. Do not use a generated Bash command to transport source.

The public fields are `command`, optional `shell`, `check`, `timeout` and `skipCheck`. Keep the actual interpreter, argv, checker and effective settings fixed across corrections. Only source is editable. A string selects a named adapter or a single stdin executable. An array is a literal invocation: `["uv", "run", "--with", "requests", "python", "-"]` does not implicitly request Python checking. No `language` or caller-supplied correlation field.

Use a small table for the [first-release matrix](specs/shell-interpreters/spec.md). Share stdin transport where possible. For program-as-argument tools such as awk and jq, pass source as one literal program argument and close data input; do not interpret user data as flags. Apply equivalent source conventions to parsing and execution: for example, frame PHP snippets consistently for lint and execution, and compile Python in script mode without imports from the submitted program or `.pyc` output. Check Lua with the selected engine, not an arbitrary `luac`. Keep the execution-only group unchecked by default until a non-evaluating check is demonstrated. Do not use `perl -c` as a safe parser.

### 2. Separate checker absence from failure and bypass

Select in order: explicit bypass, explicit checker argv, named/default checker, no checker. No checker skips only parsing. A configured checker that cannot run stops the attempt. Keep native prefix checks specific to the default shell. A custom checker receives the same submitted source via stdin for each candidate. It is executable work: expose the actual checker, arguments and source to host authorization, track its outcome separately and include it in effect assessment. Never dispatch it through a recursive review loop. A checker can execute its input; authorization does not make it a trusted parser.

### 3. Jev decides whether to request rewriting, not what to write

Use the published `pi-llm-as-jev` v2 client contract (`client/judgment-client.ts`). Resolve `getJudgmentService()` at the point of review and check `version === 2`. Use `judge` with one `choice` question, `ACCEPT` or `REWRITE`, and the parent signal. Supply a self-contained JSON state for each failure: bounded task intent, selector and effective setup, original and current source, diagnostic or structured exit with bounded output, and remaining slots. Treat text as untrusted evidence. Do not send the branch transcript, environment or hidden reasoning. Jev owns backend selection. Do not assume that it stores prior answers, writes commands or explains a choice.

```text
original shell call (one toolCallId)
  check if selected --> run if admitted --> success --> final result
        |                       |
     invalid                nonzero
        +-----------+-----------+
                    v
              Jev choice -------- ACCEPT --> last result or diagnostic
                    |
            REWRITE | unavailable: main model also chooses
                    v
        same main-model continuation ----- decline --> stop
                    |
            correction + effect plan (charge one slot)
                    |
        pure check if any --> authorize plan --> undo if needed
                                                   |
                  review again <-- rejection <-- custom check if any
                                                   |
                                         run if admitted
                                                   |
                                nonzero + budget --> review again
```

Accept only a completed, valid choice. A missing or incompatible service, service-local timeout, error, dropped answer or malformed result delegates the choice to the main model. A valid `ACCEPT` is not an outage. Parent cancellation, stale ancestry, parent timeout or uncertain termination stops everything, including fallback. Never send an invalid script to execution just because review failed.

### 4. Keep the original call open

Capture the main agent's context before the first await, including completed sibling results. Lazily reuse the existing in-memory inquiry (`wholeAttemptLimit: 1`) only on `REWRITE` or fallback. This is the current main model with the original provider, branch, thinking and image policy, not another configured reviewer. Keep subsequent submissions paired with fresh feedback in the same continuation. No public subagent, newly scheduled parent turn or retry-by-history-ID. A new public call would expose intermediate failures and reset the budget.

The private submission can decline or supply corrected source, a brief reason, optional submission-only bypass and a disposition for prior effects. For fallback it also makes the accept/rewrite choice. It cannot run tools. Reject malformed, duplicate and stale submissions. Replace the universal Bash token comparison with intent-preserving repair instructions and exact authorization of the proposed operation. Do not reject parentheses in a Python expression. Preserve protections against introducing new operations, changing targets or suppressing failure. Neither a Jev verdict nor a proposed correction grants execution rights.

Keep one counter, original source, candidate, last target result and outstanding effects. Charge each submitted replacement before checking it. A rejected candidate changes the diagnostic, not the last target or its effects. Never reset the budget on fallback or retry. After the third proposal, run it if admissible but request no fourth. A successful initial call creates no inquiry or history entry.

### 5. Model assessment replaces proof, not authorization

`src/replay.ts` should coordinate the following dispositions rather than inspect Linux Bash paths, exit 127 or directory leases. The main model considers the whole attempt, including wrappers, external checks and any prior writes. It can judge effects without a machine-verifiable snapshot.

| Assessment | Parent behavior |
| --- | --- |
| No prior effects | Run the checked and authorized correction. |
| Reversible | Require a concrete, narrow undo invocation from the main model. Authorize both operations before undo. Run undo once, then replay once only on confirmed zero exit. |
| Unknown, irreversible or contested | Keep the failure. No cleanup or replay. |

An undo invocation identifies its interpreter and source. It has no recursive repair, independent budget or implicit authority. Use Pi nested dispatch for each changed operation. Bind single-use permission to session, live parent ID, action role, effective selector and args, source, checker and timeout. Reject changed inputs after hooks. Before retry, pure built-in parsing can reject a candidate without starting recovery. An external `check` is different: its previous invocation may itself have written data, even if the target never ran. Apply the model's assessment before the first repeated external action. For reversible effects, authorize the replacement, any repeated external check and undo before cleanup. After successful undo, retire the previous effects, run the authorized checker once and record any new effects, even on rejection. Only an admitted target may run. If the host cannot authorize in that order, stop without cleanup or replay. Keep checking currentness before effects. On denial do not start undo. On failed or indeterminate undo report uncertain restoration and retain the prior target result. A successful undo exit is not independent proof that state was restored. Never perform blanket workspace resets.

### 6. Keep one result and one trace

Reuse the original result decoration: unchanged accepted failures pass through, changed executions show a short command or original-to-final diff. Preserve structured target output, exit, truncation and errors. Never substitute helper output. Without an execution report the last diagnostic and history reference. Extend the branch-local record with interpreter, check mode, Jev choice or failure, fallback, assessment and actual operations. Store bounded reasons, not inference transcripts. Read old entries without rewriting them. A history write failure must never trigger execution.

## Risks / Trade-offs

- [Incorrect effect assessment] A model can repeat a write or suggest the wrong inverse. Keep host permission checks, stop on uncertainty and disclose the risk. This is not rollback proof.
- [Custom checker runs code] Treat it as an independently authorized command. Do not label it non-executing or retry it blindly.
- [Policy migration] Rules matching `bash` or `powershell` may miss `shell`. Test permission hooks on both Pi hosts and document policy migration before rollout.
- [Model disclosure and cost] Bound and redact evidence. A rewrite can require both a Jev question and main-model generation. Count only the usage each component owns.

## Migration Plan

Migrate prompts and permission rules to `shell`, including its interpreter and checker fields. Exercise the extension in isolated sessions with and without Jev on both hosts. Verify old history, tool selection, denied operations and cancellation. To roll back, restore the previous extension and tool policies and restart Pi. No history conversion or replay is required. Rolling back cannot undo executed commands.
