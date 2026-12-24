## Why

Agents wrap scripts in shell quoting or heredocs because Pi exposes shell-specific tools. The outer parser misses script errors, and even a simple typo in a read-only Python script falls outside the Linux Bash replay rules.

## What Changes

- **BREAKING**: expose `shell` instead of `bash` and `powershell` for agent execution. Keep `shell_history` and native default-shell behavior.
- Accept raw source, a named interpreter or literal argv, and optional checker argv. Ship common runtime adapters together. No checker means runtime review remains active.
- Use `pi-llm-as-jev` v2 to choose whether a failure warrants a rewrite. Ask the active main model for a correction only when needed. If Jev fails, that same model also decides whether to rewrite.
- **BREAKING**: accept the main model's assessment of effects and any necessary undo command instead of requiring machine proof. A mistaken assessment can repeat effects or undo unrelated work.
- Preserve one original call, one three-correction budget, host authorization before recovery, one final result and one branch-local trace. Record the interpreter, decision source and actual recovery outcomes.

## Capabilities

### New Capabilities

- `shell-interpreters`: named runtimes, literal argv, source transport and checker selection.

### Modified Capabilities

- `shell-command-repair`: unified entry point, optional checks, Jev choices, fallback and linked main-agent repairs.
- `shell-history`: distinguish interpreter selection, decision source and actual outcomes within one call.

## Impact

Affects `index.ts`, native execution, preflight, review, permissions, replay, history, tests and documentation. Callers and allowlists must migrate to `shell`. Both Pi hosts must retain process ownership and cancellation. Use the Jev service when available, reuse the in-memory main-model inquiry for generation and fallback, and use installed runtimes only.
