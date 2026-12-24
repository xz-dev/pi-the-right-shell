## Why

Private shell corrections inherit the main model's full thinking level even for simple typos. Separately, a real Python repair returned 42 and reached `agent_settled`, but the CLI did not exit before the 145-second harness timeout.

## What Changes

- Extract Continue Watchdog's cache-aware thinking cap into `pi-extension-utils`. Keep Watchdog behavior unchanged and reuse the policy for shell corrections and Jev fallback, defaulting to `medium` without raising lower levels.
- Keep the main session and Jev's own inference settings unchanged. Preserve inheritance for cache-sensitive models and explicit exclusions.
- Release provider resources for the private shell session once the entire repair flow ends, including error and cancellation paths. Preserve reuse across correction rounds and isolate concurrent calls.
- Verify request effort and process termination independently. A correct result alone does not prove clean shutdown.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `shell-command-repair`: define effective private thinking and the lifetime of resources owned by the private continuation.

## Impact

Shell work affects `src/review.ts`, the controller in `index.ts`, dependency pins, tests and documentation. Coordinated work in `pi-extension-utils` and `pi-continue-watchdog` requires separate repository authorization. No changes to Pi core, the provider, Jev, TODO audit, other consumers, tool inputs, history format or replay permissions.
