# pi-the-right-shell

A Pi extension that keeps the agent-facing `bash` and `powershell` tools honest: it checks how a command was written, and it does not turn a real failure into a success.

This repository targets Pi `1.10.0`. Load it only in a session you can throw away until you trust the repair rules below.

## Install

The package ships as a Pi extension (`index.ts`). From a Pi session whose working directory is this repository:

```bash
pi -e ./index.ts
```

Or add the path to the `extensions` list in Pi settings. Reload Pi after changing that list.

Unloading the extension is a new Pi process without `-e ./index.ts` (and without the settings entry). The built-in `bash` and `powershell` tools come back. Custom history entries already stored in a session stay inert: the native tools do not read them and do not run them again.

## Process ownership

Pi's built-in shell tools own their process trees when process ownership is on, which is the default. This extension cannot see that private registry. Replacing the tools in that configuration would drop cleanup, so it leaves the native tools in place and reports the limitation when the session starts.

Turn ownership off to install the wrappers:

```bash
PI_NO_PROCESS_OWNERSHIP=1 pi -e ./index.ts
```

`--no-process-ownership` sets the same variable. Only shells the host has already activated are wrapped. A shell that is not in the active tool list stays disabled.

## What the wrapper preserves

The replacement uses Pi's own `createBashToolDefinition` and `createPowerShellToolDefinition`. Working directory, Bash `shellPath`, Bash command prefix, timeout, streaming updates, cancellation, rendering, and the native result shape are the host's. `skipCheck` is the only added input. It is not passed to the shell.

`skipCheck` defaults to false. `skipCheck: true` on one call runs that command once through the native backend, including when the exit code is nonzero, and does not change the next call.

Repair, syntax checks, and `shell_history` are specified in `openspec/changes/add-shell-command-repair/` and are installed by the tasks that follow this wrapper.
