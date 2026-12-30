# pi-the-right-shell

Run a script in its own interpreter from Pi. The agent submits source to `shell` instead of wrapping it in Bash quotes or a heredoc. Successful commands run once without model review. Interactive `!` commands are unchanged.

## Load and verify

Install with `pi install git:github.com/xz-dev/pi-the-right-shell` and restart Pi. To remove it, use `pi remove git:github.com/xz-dev/pi-the-right-shell` and restart.

From a checkout with Node.js `^22.22.2`, `^24.15.0` or `>=26` and npm:

```sh
npm ci
pi -e "$PWD/index.ts"
```

To isolate the extension, start `pi -ne -e "$PWD/index.ts"` instead. No additional extension or service is required. For optional early classification, install `pi install git:github.com/xz-dev/pi-llm-as-jev` separately and restart Pi. Use `/llm-as-jev status` to check the selected backend.

Pi keeps `bash` and `powershell` alongside `shell`. The native names, arguments, prompts and renderers stay familiar. All three use the same syntax checks, failure review, repair and history. When `shell` is active, a hint at the start of each native description recommends it for other interpreters. Only `shell` exposes `shell`, `check` and `skipCheck` arguments.

`--exclude-tools shell` removes the multi-interpreter entry, not the checks on enabled native tools. Disable the extension to restore unmodified execution. The extension installs the execution tools before the first agent run, after Pi finishes resource discovery. It leaves disabled tools inactive and skips third-party overrides registered during startup or discovery and synthesized SDK base tools. If another provider owns `shell`, native repair still works, but the extension never sends interpreter-specific undo steps to that provider.

**Permission hooks:** a correction uses the original tool name. An undo without an interpreter uses the same native tool for a native call. An explicit interpreter requires `shell` and its own authorization. For `shell`, inspect the source, interpreter, arguments, custom checker and nested calls. Keep process ownership enabled on the xz fork. Official Pi and xz Pi 1.10.0-xz.520 or newer use the same extension.

In a fresh default session, ask Pi to run `git status` with `bash` and print `42` with `shell` set to `python3`. Expect both execution tools and `shell_history`. Older sessions can remember a tool selection without Bash. To restore it, add `--tools +bash` when resuming.

## Tool arguments

```json
{"command":"git status","timeout":10}
```

Omit `shell` for Pi's native backend, including its configured shell path, cwd and command prefix. If Pi resolves `sh` instead of Bash, the extension checks the script and prefix with that executable's `-n` mode. The native `bash` entry checks Pi's default backend and the standard `/bin` and `/usr/bin` paths for `bash` and `sh`. Other custom `shellPath` values retain runtime review without parser probes, even if a wrapper is named `bash` or `sh`. `shell` still requires a verified default checker unless you opt out or select an interpreter. `timeout` is in seconds. Explicit selectors do not inherit the shell prefix.

```json
{"shell":"python3","command":"from pathlib import Path\nprint(Path.cwd())"}
```

A string is one executable name, not a command line. Known names use the adapters below. Other executables receive source on stdin. The extension never installs an interpreter or silently substitutes another version.

```json
{"shell":["uv","run","--with","requests","python","-"],"command":"import requests\nprint(requests.__version__)"}
```

An array is literal argv. The first element is the executable. The rest are arguments. The tool sends the exact source on stdin without adding flags or guessing a language. Even `["python3", "-"]` has no implicit checker. A wrapper such as `uv` can install dependencies itself.

```json
{"shell":["lua5.4","-"],"check":["luac5.4","-p","-"],"command":"print(_VERSION)"}
```

An explicit `check` replaces any built-in checker. It gets the same source on stdin. Exit zero admits the source; an ordinary nonzero exit rejects it for review. A failed launch, timeout or denial stops execution. **A custom checker is an executable command.** It can write files or run the script itself. Use a parser, not a second execution command.

No checker means failures still get runtime review. `skipCheck: true` skips both checking and further review for this submission only. It does not bypass host permissions or authorize replay of prior effects.

## Named interpreter matrix

Names require a compatible executable on PATH. Built-in checks parse the entire source without running the submitted program.

| Names | Check or input convention |
| --- | --- |
| `bash`, `sh`, `dash`, `ash`, `zsh`, `fish`, `ksh`, `ksh93`, `mksh` | Matching shell's no-execution mode |
| `powershell`, `pwsh` | PowerShell parser |
| `python`, `python3`, `pypy`, `pypy3` | Compile as a script |
| `node`, `nodejs`, `ruby` | Native syntax mode |
| `php` | Tagless snippet, e.g. `echo PHP_VERSION;`, linted with the same opening tag as execution |
| `lua`, `lua5.1`, `lua5.2`, `lua5.3`, `lua5.4`, `luajit` | Compile in the selected engine |
| `Rscript`, `julia`, `elixir` | Parse without evaluation |
| `nu`, `bun`, `deno`, `perl`, `tclsh`, `sqlite3`, `cmd` | Execution only. Named SQLite uses an in-memory database. Perl `-c` is not a safe preflight because it runs `BEGIN` blocks. |
| `awk`, `gawk`, `jq` | Execution only. The program is a literal argument. No separate data stream is supplied; jq starts with null input. |

## What happens on failure

Review stays inside the original `bash`, `powershell` or `shell` call. If `pi-llm-as-jev` v2 is loaded, **Reviewing(jev)** classifies an ordinary nonzero exit of the original command once. Syntax errors, checker rejections and failures after a correction go straight to the active agent (**Reviewing**).

- A clear non-repair result, such as `grep` finding no matches or a genuine test failure, returns unchanged. No private agent session opens.
- For a clear command error, the agent gets a shorter form without the accept-or-repair question. It can propose a correction with an effect assessment or give only a reason to stop.
- An absent, uncertain, failed or invalid classifier result leaves the full decision to the agent. Shell waits at most 1.5 seconds for classification. Cancelling the parent call stops both stages.

The agent sees the task, submitted code, diagnostic or exit status, recent output and earlier attempts. Only the agent can propose corrections and ordered undo steps.

For example, `pritn(42)` can become `print(42)` without cleanup. If a failed script created `out` and `out/child`, the agent can propose `rmdir out/child` followed by `rmdir out` before retrying. The initial command and undo steps do not count toward the limit of **three corrections**. Each proposal counts, even if parsing rejects it.

**Replay relies on model judgment, not a filesystem proof or sandbox.** A wrong assessment can repeat a write or undo unrelated work. The agent must consider wrappers, prefixes, redirects, external checkers and earlier executions. If effects are uncertain or irreversible, it must stop. Pi authorizes the replacement and any repeated external checker before cleanup. Each undo step requires separate authorization and a successful exit before the next step. If a step fails or Pi denies it, the extension stops without retrying. Earlier undo steps may already have changed the workspace. Exit zero does not prove restoration.

The agent receives one final result with the last real target output and status. A changed execution adds the executed command or an original-to-final diff. Helper output does not replace the target result. If nothing executed, the tool reports the diagnostic instead of inventing an exit code.

### Private thinking and cleanup

The private review normally uses at most `medium` thinking. An eligible `xhigh` session requests `medium`; `low` stays `low` and `off` stays off. If a level is unavailable, the extension chooses a supported lower level rather than rounding up. The main session's settings do not change.

The shared `pi-extension-utils/thinking-cap` policy preserves inherited effort for excluded model families and cache-sensitive APIs. Azure and Codex Responses inherit. OpenAI Responses and Anthropic Messages inherit unless the model explicitly supports mid-conversation effort changes. The shell uses the shared defaults, not Continue Watchdog's configuration.

All corrections in one call reuse one private session. When review ends, including on error or cancellation, the extension releases provider resources for that session ID only. It does not close the parent or other calls. An initial success or explicit bypass opens no private session.

## History and privacy

```text
shell_history({})
shell_history({ toolCallId: "call-id-from-list", maxTokens: 512 })
shell_history({ toolCallId: "call-id-from-list", maxTokens: 512, offset: 9 })
```

The list is newest first. Details are chronological under the original ID. Follow the one-based next offset with the same budget (default 1,024 estimated tokens). Old records remain readable on their session branch. Ordinary first-attempt success creates no repair record.

Jev can use a different provider from the active agent. Its backend receives only the interpreter, command, exit code and up to the last 4,096 characters of output. It receives no conversation history. Shell skips Jev if it recognizes a secret or the interpreter and command together exceed 4,096 characters. Detection is best effort.

The active model uses the captured branch context and bounded failure evidence. History stores interpreter, source, short reasons and operation outcomes, not private reasoning or complete output. Known environment secrets are redacted on a best-effort basis. Keep credentials out of source and argv and treat session files as sensitive.

## Verification

```sh
npm run typecheck
npm test
PI_FORK_BIN=/absolute/path/to/pi PWSH=/absolute/path/to/pwsh npm run test:integration
```

Integration tests use isolated agent directories and an offline scripted provider. The fork and portable PowerShell cases need the respective environment variables. Use the fork executable directly, not a wrapper that resolves it relative to `$HOME`. Adapter fixtures cover unavailable selectors; fixture coverage is not a real runtime or Windows test.

Verified on Linux x86-64 with official Pi 1.11.0 and xz Pi 1.12.0-xz.551.0.g0abe7c6b. PowerShell 7.4.22 and 7.6.9 ran from portable installations. Other real executables tested: Bash, sh, ash, Fish, Python, Node, Ruby, Lua (including 5.1 and 5.4), LuaJIT, Perl, awk/gawk, jq, Tcl, Bun, Deno and SQLite.

Fixture-only in that environment: dash, Zsh, ksh/ksh93, mksh, PyPy/PyPy3, the `nodejs` alias, PHP, Lua 5.2/5.3, Rscript, Julia, Elixir, Nushell and cmd. The `powershell` alias was exercised with portable `pwsh`, not Windows PowerShell 5.1. Native Windows and macOS were not tested.

## License

[AGPL-3.0-only](LICENSE).
