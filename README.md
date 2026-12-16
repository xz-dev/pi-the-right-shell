# pi-the-right-shell

`pi-the-right-shell` corrects how [Pi](https://github.com/earendil-works/pi) wrote a Bash or PowerShell command. It checks the command before it runs, and on a syntax error or a reviewable nonzero exit it asks one private reviewer for a smaller correction. It does not change the job until the command succeeds, and it does not hide a real failure.

A missing quote can waste a turn. Retrying every failed command can also duplicate a write or conceal a failing test. This extension repairs the expression, then stops.

## Install

Tested with Pi **1.10.0**. The package requires Node.js `^22.22.2`, `^24.15.0`, or `>=26`.

```sh
PI_NO_PROCESS_OWNERSHIP=1 pi install git:github.com/xz-dev/pi-the-right-shell
```

Or, from a checkout of this repository:

```sh
PI_NO_PROCESS_OWNERSHIP=1 pi -e ./index.ts
```

Restart Pi after installing. `session_start` registers `shell_history`. It replaces `bash` and `powershell` only when those tools are already active and process ownership is off.

To unload it, start Pi without this extension. The built-in shell tools come back. History entries already stored in a session stay there and are not executed. Unloading does not undo a command that already ran.

## Process ownership

Pi's built-in shell tools own their process trees unless you opt out. This extension cannot see that private registry. Replacing the tools while ownership is on would drop cleanup, so the native tools stay in place and the session shows a warning. `shell_history` is still registered.

`--no-process-ownership` sets `PI_NO_PROCESS_OWNERSHIP=1`, which is the same switch the host uses to build the unmanaged shell backend.

## How it works

Checked Bash runs as `bash --noprofile --norc -n`, with `BASH_ENV` removed. An unfinished here-document is invalid even when Bash exits 0. Other warnings are not. A shell that is not Bash is not parsed as Bash, and an invalid configured prefix is not rewritten.

Checked PowerShell runs `Parser.ParseInput` in `pwsh` or `powershell` with `-NoProfile -NonInteractive`. The command is passed in `PI_RIGHT_SHELL_PARSE_INPUT`. It is not spliced into the helper.

If the checker is missing, fails to start, times out, or the call is cancelled first, nothing runs. That failure is not sent to the reviewer as a typo.

A reviewable failure opens one private in-memory fork through `pi-extension-utils/private-inquiry-feedback` (`wholeAttemptLimit: 1`). The fork uses the parent's provider, model, thinking level, and system prompt. It can call only `submit_shell_review`. The parent runs every command. There is no direct dependency on a subagent runtime and no global subagent plugin.

`ACCEPT` returns the current result. `REPAIR` may correct only an evidenced typing, quoting, escaping, reference, syntax, or invocation mistake. Expected nonzero results, real test or build failures, and an unclear path are accepted. The parent allows at most three corrections for the call, shared by syntax and runtime failures. The last correction can still run. There is no fourth proposal.

A replacement goes through Pi's nested tool dispatch, so permission hooks see the new command. Denial or a changed argument does not undo anything.

Replay is allowed only when the previous attempt had no effects, or when its only effect was `mkdir` of one new empty relative directory that this attempt created and that is still empty. That directory is removed, and the removal is checked, before the correction runs. A redirection, a command that exists and writes, a prefix that is not read-only, a shared-file append, or any other unknown effect is left as it is. If undo fails or the check disagrees, the original failure is returned with an explicit restoration warning and the correction does not run.

The model sees one result. When a different command actually ran, the text names the correction count and shows the short command, or one unified diff from the original to the final long command. `structuredContent`, the error flag, and truncation details stay those of the command that ran. An accepted failure adds no commentary.

## Usage

`skipCheck` is optional and defaults to `false`. It is not sent to the shell.

`skipCheck: true` on the agent's call runs that command once. There is no syntax check, no private review, and no further correction. The next call is checked again. A reviewer may set `skipCheck: true` on one replacement. The parent still enforces the correction limit, permission, and replay rules, then skips another check and another review of that replacement only.

`shell_history` reads the branch-local trace. It does not run a command and does not append history.

```text
shell_history
shell_history toolCallId=<id from a summary>
shell_history maxTokens=512 offset=33
```

Without `toolCallId`, summaries are newest first: call id, shell, outcome, and correction count. With `toolCallId`, that call's steps are chronological. Both views use only the current session branch, including after resume. A call that exists only on a sibling branch is the same as an unknown id.

`maxTokens` defaults to 1024 estimated tokens and covers the page, including the continuation line. `offset` is the one-based rendered line. The last page has no continuation line. A line that is too long for one page is split on Unicode code points.

History follows the session. It stores redacted command excerpts and short reasons, not full output, private prompts, or model thinking.

## Configuration

There is no settings file. The host's Bash `shellPath` and `shellCommandPrefix` are read when the session starts and passed through to Pi's own shell definitions. Only an explicit `skipCheck` bypasses checking. A configured prefix is checked with the command and is not rewritten.

## Development

```sh
npm ci
npm run build
npm run lint
npm test
```

`npm test` runs the Node test runner through `tsx`. The suite uses real Bash and, when `pwsh` is on `PATH`, PowerShell 7. Linux x64 coverage here is Bash 5.2 and PowerShell 7.4.6. Windows PowerShell 5.1 was not installed; a missing PowerShell engine is reported and the script does not run.

OpenSpec for this change lives under `openspec/`. After archive, the main specs are `openspec/specs/shell-command-repair` and `openspec/specs/shell-history`.

## License

[AGPL-3.0-only](LICENSE).
