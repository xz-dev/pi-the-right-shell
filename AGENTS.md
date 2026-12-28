# Before every development task

Check the latest Pi release (`npm view @earendil-works/pi-coding-agent@latest version`) and [upstream's built-in registry](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/tools/index.ts). Compare every built-in shell execution tool with `shellToolIds` in `src/ownership.ts`. Check the xz fork for additional IDs. Report the versions checked and any source you could not verify.

Add new shell IDs to that list. Verify that each enabled built-in stays callable and receives the same `shell` recommendation before its original description. Preserve Pi's parameters, prompts, renderers and backend settings. Route native calls through the same checks, review, repair and history as `shell`. Verify that Pi authorizes corrections under the original tool ID. Leave disabled tools inactive and skip third-party and synthesized SDK overrides.
