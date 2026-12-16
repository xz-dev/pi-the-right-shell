## Why

A missing quote can waste a turn, but retrying every failed command can duplicate writes or hide a real test failure. `pi-the-right-shell` should correct how the agent expressed a command, not change the job until it succeeds.

## What Changes

- Replace Pi's agent-facing `bash` and `powershell` tools under their existing names. Check syntax before execution. An explicit `skipCheck: true` bypasses both preflight and post-execution review for that invocation.
- On invalid syntax or a nonzero exit, ask one private in-memory fork to review the command. Keep the parent's provider, model and thinking level. The fork submits structured decisions, and the parent enforces a single limit of three corrections per tool call.
- Return expected nonzero results, genuine workflow failures and uncertain cases unchanged. Before retrying a command that had effects, undo only proven, reversible changes from that attempt and verify restoration.
- Keep one tool result. Show the actual short command or a unified diff for a long correction. Do not add text when the command was not changed.
- Record review and repair steps in the session. Expose them on demand through `shell_history`, with an estimated 1,024-token default page budget and a continuation hint.

## Capabilities

### New Capabilities

- `shell-command-repair`: Native shell delegation, syntax checks, private decisions, guarded retries and truthful results.
- `shell-history`: Branch-local records and bounded, resumable list and detail queries.

### Modified Capabilities

None.

## Impact

The extension uses Pi's public session, model and tool APIs, [pi-extension-utils](https://github.com/xz-dev/pi-extension-utils) and the selected shell parser. It follows [pi-audit-ask](https://github.com/xz-dev/pi-audit-ask) for private review, without a direct dependency on a subagent runtime. Review costs a model request even when the fork accepts a nonzero result. Only the parent saves the history record. The reviewer creates neither a session file nor a temporary decision file.

No change to Pi core, the shared library, interactive `!` commands or other agents' tools is part of this change. Unloading the extension restores the built-ins.
