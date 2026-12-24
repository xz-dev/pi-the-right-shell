# pi-the-right-shell

Run a script in its own interpreter from Pi. The agent submits source to `shell` instead of wrapping it in Bash quotes or a heredoc. Successful commands run once without model review. Interactive `!` commands are unchanged.

## Load and migrate

Install with `pi install git:github.com/xz-dev/pi-the-right-shell` and restart Pi. To remove it, use `pi remove git:github.com/xz-dev/pi-the-right-shell` and restart.

From a checkout with Node.js `^22.22.2`, `^24.15.0` or `>=26` and npm:

```sh
npm ci
pi -e "$PWD/index.ts"
```

To isolate the extension, start `pi -ne -e "$PWD/index.ts"` instead. To enable [pi-llm-as-jev](https://github.com/xz-dev/pi-llm-as-jev), load its v2 extension in the same Pi session. No separate service process is needed. Without Jev the active main model makes the review decision.

**Breaking change:** migrate agent prompts, tool lists and permission hooks from `bash` and `powershell` to `shell`. Inspect the source, interpreter and arguments, custom checker and nested calls, not just the tool name. A policy that only handles the old names can miss new requests. The extension replaces enabled built-in execution entries on supported hosts. It does not turn on a disabled shell environment. Keep process ownership enabled on the xz fork. Official Pi and xz Pi 1.10.0-xz.520 or newer use the same extension.

In a clean session ask Pi to list active tools, run `git status` with `shell`, and print `42` with `shell` set to `python3`. Expect `shell` and `shell_history`, not separate Bash and PowerShell entries. Start a **new session** without the extension to restore the native tools. When resuming a session that recorded `shell` after unloading, add `--tools +bash` to the resume command. Pi restores the saved tool selection, so restart alone need not reactivate Bash on that branch. Restore the old permission rules if rolling back. Loading a session does not replay or undo commands.

## Tool arguments

```json
{"command":"git status","timeout":10}
```

Omit `shell` for Pi's native backend, including its configured shell path, cwd and command prefix. `timeout` is in seconds. Explicit selectors do not inherit the shell prefix.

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

A syntax rejection or ordinary nonzero exit can trigger one Jev choice: accept the result or request a rewrite. A valid acceptance returns the failure unchanged. If Jev is absent, incompatible, unavailable or fails to return a usable choice, the active main model makes the choice. Cancelling the parent call stops review rather than starting fallback.

The active main model supplies any correction and assesses earlier effects in a private continuation of the original call. It can decline. It considers wrappers, prefixes, checker runs and previous executions. At most three proposals share one budget, even if parsing rejects them. An accepted test failure stays a failure. The plugin does not change tests or install packages to force success.

**Replay relies on model judgment, not a filesystem proof or sandbox.** A wrong assessment can repeat a write or undo unrelated work. The parent asks Pi to authorize the actual replacement, any repeated external checker and any necessary undo before cleanup. If undo is required it runs once before repeating the checker or target. Uncertain effects, denied operations and failed undo stop replay. Exit zero from undo does not prove restoration.

The agent receives one final result with the last real target output and status. A changed execution adds the executed command or an original-to-final diff. Helper output does not replace the target result. If nothing executed, the tool reports the diagnostic instead of inventing an exit code.

### Private thinking and cleanup

For both rewrites and fallback, the private main-model request normally uses at most `medium` thinking. An eligible `xhigh` session requests `medium`; `low` stays `low` and `off` stays off. If a level is unavailable, the extension chooses a supported lower level rather than rounding up. The main session and Jev's own inference settings do not change.

The shared `pi-extension-utils/thinking-cap` policy preserves inherited effort for excluded model families and cache-sensitive APIs. Azure and Codex Responses inherit. OpenAI Responses and Anthropic Messages inherit unless the model explicitly supports mid-conversation effort changes. The shell uses the shared defaults, not Continue Watchdog's configuration.

All corrections in one call reuse one private session. When review ends, including on error or cancellation, the extension releases provider resources for that session ID only. It does not close the parent or other calls. An initial success or immediate Jev acceptance opens no private main-model session.

## History and privacy

```text
shell_history({})
shell_history({ toolCallId: "call-id-from-list", maxTokens: 512 })
shell_history({ toolCallId: "call-id-from-list", maxTokens: 512, offset: 9 })
```

The list is newest first. Details are chronological under the original ID. Follow the one-based next offset with the same budget (default 1,024 estimated tokens). Old records remain readable on their session branch. Ordinary first-attempt success creates no repair record.

Jev receives task and command evidence and bounded diagnostics. The active model uses its captured context for generation or fallback. Providers can differ. History stores interpreter, source, short reasons, decision source and operation outcomes, not private reasoning or complete output. Known environment secrets are redacted on a best-effort basis. Keep credentials out of source and argv and treat session files as sensitive.

## Verification

```sh
npm run typecheck
npm test
PI_FORK_BIN=/absolute/path/to/pi PWSH=/absolute/path/to/pwsh \
  PI_JEV_ENTRY=/absolute/path/to/pi-llm-as-jev/src/index.ts npm run test:integration
```

Integration tests use isolated agent directories and an offline scripted provider. The fork, portable PowerShell and real Jev cases need the respective environment variables. Adapter fixtures cover unavailable selectors; fixture coverage is not a real runtime or Windows test.

Verified on Linux x86-64 with official Pi 1.11.0 and xz Pi 1.10.0-xz.520.1.ga499f530, both with and without the Jev v2 plugin. PowerShell 7.4.22 and 7.6.9 ran from portable installations. Other real executables tested: Bash, sh, ash, Fish, Python, Node, Ruby, Lua (including 5.1 and 5.4), LuaJIT, Perl, awk/gawk, jq, Tcl, Bun, Deno and SQLite.

Fixture-only in that environment: dash, Zsh, ksh/ksh93, mksh, PyPy/PyPy3, the `nodejs` alias, PHP, Lua 5.2/5.3, Rscript, Julia, Elixir, Nushell and cmd. The `powershell` alias was exercised with portable `pwsh`, not Windows PowerShell 5.1. Native Windows and macOS were not tested.

In a live xz Pi run with `low` thinking, Jev requested a rewrite of `pritn(6 * 7)`. The one outer result returned `42`. The CLI reached `agent_settled` after 30.752 seconds and exited naturally 455 ms later with code zero. The thinking-level examples above were checked separately by capturing request options, not by timing this run.

## License

[AGPL-3.0-only](LICENSE).
