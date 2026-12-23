# pi-the-right-shell

Check [Pi](https://github.com/earendil-works/pi) agent commands before Bash or PowerShell runs them. If a command has a syntax error or exits nonzero, the current model can suggest a small correction. The extension checks the proposal, asks Pi to authorize it, and reports what actually ran.

| Agent command | Expected behavior |
| --- | --- |
| `printf 'hello` | The parser catches the missing quote before anything runs. The reviewer can propose `printf 'hello'`. |
| `gti status` | If Bash could not find `gti` and the extension can rule out earlier effects, the reviewer can propose `git status`. |
| `grep needle file` with no match | The nonzero exit is a valid answer. Keep the original result. |
| `echo start >> log; gti status` | Keep the failure. Retrying the command could append a second line. |

## Install

Use the same command on **official Pi and the xz fork**. Leave process tracking enabled. No `PI_NO_PROCESS_OWNERSHIP` setting or global subagent extension is needed.

```sh
pi install git:github.com/xz-dev/pi-the-right-shell
```

Restart Pi. To try the extension from a checkout instead, without changing your installed packages:

```sh
git clone https://github.com/xz-dev/pi-the-right-shell.git
cd pi-the-right-shell
npm ci
pi -ne -e ./index.ts
```

`-ne` turns off extension discovery for this run. The explicit `-e` still loads this extension. Ask Pi to run `printf 'hello'` with the Bash tool and then call `shell_history`. A successful first attempt needs no review and creates no history entry. Interactive `!` commands are unchanged.

To remove the installed package, run the following command and restart Pi. For the checkout method, just restart without `-e`.

```sh
pi remove git:github.com/xz-dev/pi-the-right-shell
```

Unloading restores the native tools. It neither replays nor undoes commands from saved sessions.

## What gets checked

The extension wraps active built-in shell tools only. Pi still controls the working directory, shell settings, permission hooks, streaming, timeout and cancellation. Bash uses `--noprofile --norc -n` with startup input disabled. An unterminated here-document counts as a syntax error even when Bash exits zero. PowerShell passes the script as data to `Parser.ParseInput`. If the checker cannot start, times out or does not support the selected shell, the command does not run.

A failure can start one private, in-memory review using the current model, thinking level and branch context. The reviewer can accept the result or propose a correction. It cannot run commands. The parent allows **at most three proposals per call**, including proposals that fail parsing. Each replacement goes through Pi's permission hooks again. A denial or an argument change stops the retry before any undo.

A repaired result shows the command that ran, or a unified diff for a long command. The native structured output, exit status and truncation details stay intact. An accepted failure gets no extra commentary.

### Skip review for one call

These examples show tool arguments, not shell commands:

```text
bash({ command: "git status", timeout: 10 })
bash({ command: "grep needle file", skipCheck: true })
```

`skipCheck: true` skips parsing and review for this submission only. It still goes through Pi's permissions. It cannot authorize replay of an earlier attempt. The next call is checked normally.

### When a retry is safe

A syntax error can be corrected before the first execution. Once a command has run, the default extension only retries a narrow case: a simple, literal command under system Bash on Linux, with evidence that the executable was missing and the shell returned 127. An exit code alone is not proof. Pipelines, redirections, configured prefixes, uncertain termination and unknown effects prevent replay. The normal CLI never removes a directory.

SDK integrations should use `installShellRepair(pi)` so the extension can observe authorization events. Only an embedding that controls **all writers** to an isolated workspace may supply `installShellRepair(pi, { lease: { cwd, exclusive } })`. `exclusive()` must confirm that control is still held. This permits restoration of a newly created, unchanged, empty directory after `mkdir name && <missing command>`. If removal or verification fails, the extension reports uncertain restoration and stops.

## Inspect a review

```text
shell_history({})
shell_history({ toolCallId: "call-id-from-list", maxTokens: 512 })
shell_history({ toolCallId: "call-id-from-list", maxTokens: 512, offset: 9 })
```

The list is newest first. Details show checks, proposals, executions, replay decisions and recovery steps in order. Both views default to 1,024 estimated tokens including the continuation hint. Follow the **offset printed on the page** with the same budget. Offsets count rendered lines from 1. A different branch, budget or set of entries can change the numbering.

**Privacy and cost:** In-memory review still sends the captured context, command and bounded failure evidence to the selected provider. Each decision costs a model request. History stays with the session and is visible on the current branch, including after resume. It stores commands and brief reasons, not the private conversation, model thinking or full output. Redaction is best effort. Avoid putting secrets in commands and treat session files as sensitive.

## Compatibility and development

- Tested on Linux x86-64 with official Pi **1.10.0**, xz Pi **1.10.0-xz.520.1.ga499f530** with default process ownership, and Bash **5.3**. Earlier xz 1.10.0 builds keep the native shells for process cleanup. Upgrade the host rather than disabling tracking.
- Pi's native `powershell` tool is Windows-only and must already be active. Linux tests use portable PowerShell **7.6.9** for parsing and execution through Pi's public operations interface. Windows native transport and Windows PowerShell 5.1 have not been verified.
- Use Node.js `^22.22.2`, `^24.15.0` or `>=26` and npm.

```sh
npm ci
npm run build
npm run lint
npm test
# Include the fork executable and portable PowerShell in the integration run:
PI_FORK_BIN=/absolute/path/to/pi PWSH=/absolute/path/to/pwsh npm run test:integration
```

The CLI tests use an offline scripted provider in isolated sessions. They check the actual tool schema, repairs, failure preservation, paged history after resume and unloading. The fork test also checks tracking and cancellation of a live process. The optional integration cases skip when their executables are not supplied.

## License

[AGPL-3.0-only](LICENSE).
