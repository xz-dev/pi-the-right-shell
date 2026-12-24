## Context

`src/review.ts` captures the parent level and passes it unchanged to `streamSimple` under a child session ID. The parent owns the correction loop in `index.ts`, but its finalizer only saves history. The prior live run completed the repair and emitted `agent_settled` before the harness timed out. A separate investigation reported retained provider WebSockets keyed by child ID. Test that diagnosis independently of the thinking cap: reducing reasoning cannot release an idle connection.

## Goals / Non-Goals

**Goals:** keep the same active model, captured context, lazy continuation and correction budget. Limit effort only where cache compatibility permits. Release resources on all terminal paths.

**Non-goals:** no new agent, global thinking mutation, new shell arguments, Jev settings changes, provider-specific socket handling, process exit override or automatic adoption by unrelated plugins.

## Decisions

### Share the policy, not consumer configuration

Extract the pure policy from `pi-continue-watchdog/src/config.ts` into a lightweight public `pi-extension-utils` subpath. Keep the ordered levels, `capThinkingLevel`, `skipsThinkingCap` and default exclusions together. Preserve Watchdog's existing configuration, validation and call behavior in `src/runtime.ts`. Do not import a sibling checkout, depend on Watchdog at runtime or maintain two independent policy copies.

The shared policy accepts `inherit` or a ceiling from `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Retain unknown parent levels. Use Watchdog's default case-insensitive provider/model exclusions (`claude-3`, `claude-opus-4`, `claude-sonnet-4`, `claude-haiku-4`, `gpt-5`, `/o1`, `/o3`, `/o4-`). An explicit list replaces the defaults. Azure and Codex Responses inherit. OpenAI Responses and Anthropic Messages inherit unless `supportsMidConvoEffort` is explicitly true. Other APIs use the cap unless excluded.

Shell consumes the shared defaults, not Watchdog's user settings. Do not add a new configuration file. Resolve once from the captured model and level. For an eligible model use the highest supported level no higher than either parent or ceiling. If no safe supported reduction exists, inherit. Pi's generic clamp alone can round an unsupported level upward. Preserve the existing omission of reasoning for `off`. Both the `REWRITE` and fallback branches use this value. Jev still owns its independent choice request.

### Give the correction loop ownership of cleanup

Keep snapshot capture separate from opening the lazy child. At creation, associate that child's ID and a release operation with the original call before any fallible model work. Keep the same child for later rounds. Enclose the entire child lifetime in a finalizer, not individual requests. Abort outstanding review on cancellation and stop accepting late results. Release even when the branch is no longer current or history cannot be written.

Use the host's public `cleanupSessionResources(childId)` from `@earendil-works/pi-ai` with the exact nonempty child ID. Do not call it without an ID, with the parent ID or through a second bundled copy of the provider registry. The installed API can throw an aggregate error from callbacks. Contain and report cleanup failure separately without masking the primary result, repeating the command or suppressing trace persistence. Do not rely on main-session disposal or manually close all sockets.

### Prove the two outcomes separately

- Capture the reasoning sent on eligible, excluded, inherited, low and disabled requests. Verify main-session and Jev settings before and after. Keep the existing safety, authorization and replay regressions.
- Use an instrumented provider cleanup callback and an idle connection or timer keyed by session ID. Compare the unpatched and patched paths with the same thinking level. Check cleanup count, ownership and natural process exit, not just the last agent event.
- Repeat the live `pritn(6 * 7)` probe with the real Pi CLI, provider and Jev. Record the actual decision path, one outer result, `42`, final event, exit code and time from settlement to exit. Allow a separate overall inference deadline. Require normal exit within five seconds after settlement in an otherwise idle isolated process. A harness kill is a failure.

## Risks / Trade-offs

- Lower effort can affect undo assessment. Keep existing stop-on-uncertainty and host authorization safeguards. Compare the same repair cases under inherited and capped effort.
- Provider compatibility metadata can be incomplete. Preserve Watchdog's exclusions and measure cache reuse where usage data is available. Do not promise token savings without measurements.
- Separate repositories have independent release and authorization boundaries. Treat the shared package and Watchdog migration as coordinated external deliverables. A Shell-only apply must not edit sibling repositories or silently substitute a local copy.

## Migration Plan

The cleanup fix can land independently of the shared release. Publish or otherwise make an immutable shared revision available under separate authorization, verify its packaged export, then migrate Watchdog and pin Shell to that revision. Test clean installs. To roll back the optimization, select inheritance or revert the consumer pin and policy integration together while retaining the cleanup fix. No session data migration is required.
