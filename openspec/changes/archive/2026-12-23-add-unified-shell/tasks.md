## 1. Unified execution

- [x] 1.1 Register `shell` and select it instead of active built-in `bash` and `powershell`. Test the visible schema, `shell_history`, disabled execution, provider conflicts, unsupported hosts, interactive commands and unload behavior.
- [x] 1.2 Resolve omitted, named, unknown and argv selectors. Verify default prefix and cwd, literal arguments, empty and malformed inputs, missing executables and unchanged stdin for the `uv` example with a recording fixture.
- [x] 1.3 Integrate direct interpreter execution with host process ownership and native result handling. Compare streaming, exit status, truncation, timeout and cancellation with native calls.

## 2. Interpreter and checker coverage

- [x] 2.1 Add the shell-family and PowerShell adapters listed in `shell-interpreters`. Test dialect selection, startup isolation, late syntax errors, Bash heredoc warnings and non-execution of sentinel writes.
- [x] 2.2 Add the Python, PyPy, Node, PHP, Ruby and Lua families. Test every selector and alias, matching checker versions, multiline and Unicode source, PHP tagless snippets and compile-only behavior.
- [x] 2.3 Add Rscript, Julia and Elixir parsing and the complete execution-only group. Test valid and invalid syntax for checked adapters, one Perl `BEGIN` execution, literal awk/jq program arguments and runtime review without a parser.
- [x] 2.4 Implement explicit checker argv and bypass precedence. Test exact source delivery, override of a built-in check, zero and nonzero exits, launch failure, denial, timeout, no checker and submission-only `skipCheck`.

## 3. One review flow per original call

- [x] 3.1 Use the Jev v2 public client for one `ACCEPT`/`REWRITE` choice per eligible failure. Test bounded self-contained evidence, untrusted output, unchanged accepted failures and zero review requests for ordinary success or host failures.
- [x] 3.2 Route `REWRITE` to the existing main-model continuation. Test that missing, incompatible, failed, timed-out or malformed Jev responses let the same model decide, while a valid acceptance or cancelled parent never starts fallback.
- [x] 3.3 Extend the private submission for effect assessment and optional undo. Test captured branch, model and thinking level, valid Python repairs, unsafe task changes, malformed replies, duplicate candidates and absence of execution tools or new public turns.
- [x] 3.4 Retain a single three-proposal counter across parsing failures, runtime failures and fallback. Script a failed execution followed by a rejected correction and verify outstanding effects survive, no fourth proposal occurs and only one outer result returns.

## 4. Authorization and replay

- [x] 4.1 Bind single-use nested authorization to the live parent, session, operation and exact effective inputs. Test hook mutation, denials, concurrent identical calls, stale IDs and bypass submissions without recursive reviews.
- [x] 4.2 Replace Linux Bash and workspace-proof gates with the main model's assessment. Exercise an effect-free Python typo, reversible directory creation without a lease, an unknown effect and a missing inverse. Assert precise execution counts.
- [x] 4.3 Authorize the replacement, any repeated external checker and required undo before cleanup. Test a checker that writes then rejects: no repeat before recovery, no cleanup on denial, new effects tracked after rechecking and no target execution on rejection.
- [x] 4.4 Stop on failed undo, uncertain termination, timeout, cancellation or branch changes. Inject each between phases and verify no later operation starts, the prior target result survives and uncertain restoration is reported.

## 5. Results, history and rollout

- [x] 5.1 Preserve native output and the original-to-final repair notice. Test accepted failures, no execution, long diffs and helper errors without fabricated target exits or intermediate public results.
- [x] 5.2 Extend one branch-local trace per original ID with interpreter, check, Jev, fallback, effect and recovery facts. Test redaction, legacy records, paged resume, concurrent calls and history failures without replay.
- [x] 5.3 Run type checking, tests and isolated official Pi and xz integration sessions with and without Jev. Verify live process cancellation, permission ordering and single-result recovery. Record real engine coverage separately from fixture coverage and list unavailable platforms.
- [x] 5.4 Document migration of tool names and permission rules, selector examples, the full interpreter matrix, Jev fallback, custom-check and replay risks, history and rollback. Verify the documented load, usage and unload steps in a clean session.
