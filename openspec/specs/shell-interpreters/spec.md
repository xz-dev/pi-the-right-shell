# shell-interpreters Specification

## Purpose

Let the agent submit source directly to an installed interpreter, with syntax checking when available, without quoting it for an intermediate shell.

## Requirements

### Requirement: Select the interpreter per call

`shell` SHALL accept a source string `command` and an optional `shell` selector. Omission SHALL preserve the host's default shell and settings. A nonblank string SHALL identify one executable, not a command line. A nonempty string array SHALL specify the exact executable and arguments. Array mode SHALL pass the unchanged source on stdin without appending flags, expanding arguments, interpreting wrappers, inferring a language or applying the host shell prefix. An unrecognized executable string SHALL use the same convention as a one-element array. An empty executable, malformed argv or a NUL in an argument SHALL fail before launch. An unavailable interpreter SHALL NOT trigger a different interpreter or automatic installation.

#### Scenario: Use the host default
- **WHEN** the agent submits only `command` for `git status`
- **THEN** the configured native backend gets the effective command, including any configured prefix exactly once.

#### Scenario: Run an environment-specific Python
- **WHEN** the selector is `["uv", "run", "--with", "requests", "python", "-"]`
- **THEN** `uv` receives exactly the specified arguments and the raw script on stdin. The tool neither searches the array for Python nor runs a Python checker implicitly.

#### Scenario: Literal arguments and unknown executables
- **WHEN** an argv argument contains spaces, quotes, dollar signs or semicolons
- **THEN** the argument remains one literal element, and a missing executable produces a launch diagnostic without a shell fallback.
- **WHEN** the agent names an unknown installed interpreter with no arguments
- **THEN** that executable receives the source on stdin and nonzero exits remain eligible for review.

### Requirement: Provide first-release named interpreters

The first release SHALL support direct execution for the following string selectors where installed and platform-compatible. A named adapter SHALL use the selected executable, not another version on PATH. A documented check SHALL parse the same source dialect without evaluating the submitted program. Execution-only adapters SHALL retain runtime review without claiming a check passed.

| Named selectors | Default behavior |
| --- | --- |
| `bash`, `sh`, `dash`, `ash`, `zsh`, `fish`, `ksh`, `ksh93`, `mksh` | Matching non-executing syntax mode |
| `powershell`, `pwsh` | Selected PowerShell parser |
| `python`, `python3`, `pypy`, `pypy3` | Compile as a script without executing it |
| `node`, `nodejs`, `php`, `ruby` | Native syntax check; PHP accepts a snippet without opening tags |
| `lua`, `lua5.1`, `lua5.2`, `lua5.3`, `lua5.4`, `luajit` | Compile only with the selected Lua engine |
| `Rscript`, `julia`, `elixir` | Parse source without evaluation |
| `nu`, `bun`, `deno`, `perl`, `tclsh`, `awk`, `gawk`, `jq`, `sqlite3`, `cmd` | Execution supported; no implicit checker unless a non-evaluating check is validated and documented for that adapter |

#### Scenario: Direct Python and PHP snippets
- **WHEN** the agent selects `python3` with a multiline script or `php` with `echo PHP_VERSION;`
- **THEN** the matching parser checks the snippet and the selected runtime executes it once without an outer Bash or PowerShell script.

#### Scenario: Parse with the selected dialect
- **WHEN** a selected Lua or shell version rejects syntax accepted by another installed version
- **THEN** the selected dialect governs both the diagnostic and execution.

#### Scenario: No safe implicit checker
- **WHEN** a Perl program contains a `BEGIN` block
- **THEN** the tool does not run that block in a compile-only preflight and runs the program only once on ordinary success.

### Requirement: Choose a checker independently of execution

An explicit `check` SHALL be a nonempty literal argv with the same argument validation as `shell` arrays. Unless `skipCheck` is true it SHALL replace any implicit checker. The checker SHALL receive the candidate source on stdin, not an interpolated command line. The host SHALL authorize this external action with its real arguments and input. It SHALL NOT be assumed free of effects. An ordinary zero exit admits the candidate; an ordinary nonzero exit rejects it with the checker diagnostic. Failure to launch, timeout, cancellation or an indeterminate exit SHALL NOT count as a syntax finding or permission to execute.

#### Scenario: Custom check on each candidate
- **WHEN** the agent supplies `["luac5.4", "-p", "-"]` and the checker rejects the initial submission
- **THEN** the target does not run. An eligible correction uses that same checker on the corrected source before execution.

#### Scenario: Literal invocation of a known interpreter
- **WHEN** `shell` is `["python3", "-"]` with no `check`
- **THEN** the tool skips parsing without bypassing runtime review, unlike `skipCheck: true`.

#### Scenario: Missing or denied custom checker
- **WHEN** an explicitly selected checker cannot start or the host denies it
- **THEN** the tool reports that failure without running the target or substituting the built-in check.
