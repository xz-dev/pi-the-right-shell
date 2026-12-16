# pi-the-right-shell

A Pi extension that corrects how the agent wrote a Bash or PowerShell command. It does not change the job until the command succeeds, and it does not hide a real failure.

The host is Pi `1.10.0`. Load the extension in a disposable session before using it in a normal one.

## Install

From this repository:

```bash
PI_NO_PROCESS_OWNERSHIP=1 pi -e ./index.ts
```

`--no-process-ownership` sets the same variable. You can also add `./index.ts` to Pi's `extensions` setting and start Pi with ownership off. Reload Pi after changing that list.

`session_start` registers `shell_history` and, when ownership is off, replaces the `bash` and `powershell` tools the host has already activated. A shell that is not active stays disabled.

## Unload

Start Pi again without `-e ./index.ts` and without the settings entry. The built-in `bash` and `powershell` tools come back. Custom history entries already in a session stay where they are. The native tools do not read them and do not run them.

Unloading does not undo a command that already ran.

## Process ownership

Pi's built-in shell tools own their process trees unless ownership is turned off. This extension cannot see that private registry. Replacing the tools while ownership is on would drop cleanup, so the native tools stay in place and the session shows a warning. `shell_history` is still registered.

## skipCheck

Both shell tools accept optional `skipCheck` (default `false`). It is not sent to the shell.

`skipCheck: true` on the agent's call runs that command once. There is no syntax check, no private review, and no further correction. The next call is checked again.

A reviewer may set `skipCheck: true` on one replacement. The parent still enforces the correction limit, permission, and replay rules, then skips another check and another review of that replacement only.

## What gets checked

Checked Bash runs in the configured Bash as `bash --noprofile --norc -n`, with `BASH_ENV` removed. An unterminated here-document is invalid even when Bash exits 0. Other warnings are not. A shell that is not Bash is not parsed as Bash, and an invalid configured prefix is not rewritten.

Checked PowerShell runs `Parser.ParseInput` in `pwsh` or `powershell` with `-NoProfile -NonInteractive`. The command is passed in `PI_RIGHT_SHELL_PARSE_INPUT`, not spliced into the helper.

If the checker is missing, fails to start, times out, or the call is cancelled first, nothing runs and the failure is not sent to the reviewer as a typo.

## Review and replay

A nonzero exit, or invalid syntax, opens one private in-memory review. It uses the parent's provider, model, thinking level, and system prompt, and it can call only `submit_shell_review`. The parent runs every command. There are at most three corrections for the call, shared by syntax and runtime failures. `ACCEPT` returns the current result. `REPAIR` may replace only an expression mistake.

A replacement goes through the host's nested tool dispatch, so permission hooks see the new command. A denial or a changed argument does not undo anything. The previous attempt is replayed only when it had no effects, or when its only effect was a new empty directory created by `mkdir <relative-path>` (optionally followed by read-only commands or commands that are not on `PATH`). That directory is removed and the removal is checked before the correction runs. A redirect, a substitution, a prefix that is not read-only, a shared-file append, or any other writer is left as it is.

If undo or the check of that undo fails, the original failure is returned with an explicit restoration warning, and the correction does not run.

The model sees one result. When a different command actually ran, the text names the correction count and shows the short command, or a unified diff when the command is long. `structuredContent`, the error flag, and truncation details stay those of the command that ran. An accepted failure has no extra commentary.

## shell_history

```text
shell_history
shell_history toolCallId=call-123
shell_history maxTokens=512 offset=33
```

Without `toolCallId`, summaries are newest first: call id, shell, outcome, correction count. With `toolCallId`, that call's steps are chronological. Both read only the current session branch, including after resume. A sibling branch is the same as an unknown id. Lookups do not run a shell command and do not append history.

`maxTokens` defaults to 1024 estimated tokens and covers the page including its continuation line. `offset` is the one-based rendered line. The last page has no continuation line. A line that is too long for one page is split on Unicode code points.

History follows the session. It stores redacted command excerpts and short reasons, not full output, private prompts, or model thinking.

## Engines covered here

Linux x64, Bash 5.2, and PowerShell 7.4.6 when `pwsh` is on `PATH`. Windows PowerShell 5.1 was not installed in this environment. If `pwsh` is absent, PowerShell checks report that the parser is unavailable and do not run the script.
