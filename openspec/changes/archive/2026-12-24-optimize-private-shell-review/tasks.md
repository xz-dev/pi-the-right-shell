## 1. Shell session cleanup

- [x] 1.1 Reproduce retained child resources with an isolated Pi process and a provider fixture that holds a session-keyed connection or timer. Record settlement, open resources and exit timing before the fix with thinking unchanged.
  - Before fix (official Pi, two repair rounds, 8 s timer): `agent_settled` at 1798067761611 ms, one retained child timer, natural exit 0 after 7998 ms.
- [x] 1.2 Bind a child-specific release operation to the full correction loop. Assert one cleanup for the captured child ID after success, decline and exhaustion, none between rounds and none for first-pass success, entry bypass or Jev acceptance without a child.
- [x] 1.3 Exercise request errors, invalid replies, timeout, cancellation, branch loss, concurrent calls and throwing cleanup callbacks. Verify no parent, sibling or global cleanup, duplicate effects, changed results or lost eligible history.
- [x] 1.4 Repeat the isolated process test with the original thinking level. Verify no retained child resources and natural exit within five seconds of settlement without forcing exit.
  - After fix (same fixture): zero retained timers, natural exit 0 after 26 ms on official Pi and 12 ms on xz Pi.

## 2. Shared policy prerequisites

- [x] 2.1 Under separate authorization in `pi-extension-utils`, extract the Watchdog policy and export it as a lightweight public subpath. Test every level, `inherit`, unknown levels, exclusions and API compatibility flags. Verify a clean consumer can import the packaged export and record the immutable revision.
  - `pi-extension-utils` main: `e1191eb8d85255ecfed877720cc1436e7cb94f49`. Pack installed into an empty consumer; cap and inquiry exports loaded. 76 unit tests passed.
- [x] 2.2 Under separate authorization in `pi-continue-watchdog`, consume that revision instead of the local policy copy. Verify existing defaults, configuration validation, exclusion overrides and decision requests against the pre-extraction behavior.
  - Watchdog local migration: `npm run check` passed (762 passed, 9 skipped, 0 failed). Signed and pushed to `master` at `c592772aad4d6857b81d7877f4ec0093f6dd61ed`.

## 3. Shell thinking policy

- [x] 3.1 Pin the verified utility revision and update the lockfile. Verify a clean installation resolves the new export and existing inquiry helpers without sibling checkout paths.
- [x] 3.2 Derive private effort once per call. Capture actual request options for Jev rewrites and fallback across multiple rounds. Verify eligible high levels cap at `medium`, lower levels never increase, unsupported levels do not round up, and exclusions inherit.
- [x] 3.3 Verify the parent model, thinking, branch context, Jev options, three-correction limit and authorization order remain unchanged. Compare inherited and capped runs for both an effect-free typo and a repair requiring undo.

## 4. End-to-end acceptance

- [x] 4.1 Run type checks and the full regression suite on official Pi and the supported xz fork with and without Jev. Record versions, test counts, skips and failures separately.
  - Clean build, typecheck and lint passed. Full suite 112 passed, 0 failed, 0 skipped. Official Pi 1.11.0 and xz 1.10.0-xz.520.1.ga499f530 each passed 3 CLI cases (timer, Jev absent, Jev enabled), 0 failed or skipped per host. Zero retained timers; exit after 12 ms and 13 ms respectively.
- [x] 4.2 Repeat the live Python typo probe with real Pi, the real provider and Jev. Confirm one outer execution result, corrected output `42`, the actual judgment path and natural exit code zero within five seconds after settlement. Report total inference time separately and do not count a harness timeout as success.
  - xz Pi, `openai-api-extension/gpt-6.3-astra`, low thinking, real Jev. The first prompt asked to preserve an intentional typo and returned an accepted failure (no correction). Clarifying that the desired output was the product triggered `Jev: REWRITE`. One nested `print(6 * 7)` returned `42` in one outer result. Shell duration 13.799 s including review, launch to settlement 30.752 s including inference, settlement to natural exit 455 ms, total 31.207 s, exit 0. No forced termination.
- [x] 4.3 Document the cap, cache exceptions, unchanged Jev behavior and cleanup boundary. Verify the documented examples against captured requests and the process exit log, then run strict OpenSpec validation.
