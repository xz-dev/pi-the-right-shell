import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type createBashToolDefinition, type Theme, type ToolDefinition } from "@earendil-works/pi-coding-agent";

type Shell = ReturnType<typeof createBashToolDefinition>;
type Render = NonNullable<Shell["renderResult"]>;

export function row(tool: Pick<Shell, "renderCall" | "renderResult">) {
  initTheme("dark", false);
  const theme = { fg: (_color: string, text: string) => text } as Theme;
  const context: Parameters<Render>[3] = {
    args: { command: "test" }, toolCallId: "outer", invalidate() {}, state: { startedAt: undefined, endedAt: undefined, interval: undefined }, lastComponent: undefined,
    cwd: process.cwd(), executionStarted: true, argsComplete: true, expanded: false, showImages: false,
    isError: false, isPartial: true, durationMs: undefined, outputPad: 0, keyText: () => "", keyHint: () => "",
  };
  tool.renderCall!(context.args, theme, context);
  const frames: string[] = [];
  function render(result: Parameters<NonNullable<ToolDefinition["renderResult"]>>[0], isPartial = true) {
    context.isPartial = isPartial;
    context.isError = !isPartial && !!result.isError;
    context.durationMs = isPartial ? undefined : 60000;
    // Session tools erase the details type; this fixture only renders shell results.
    const component = tool.renderResult!(result as Parameters<Render>[0], { expanded: false, isPartial }, theme, context);
    context.lastComponent = component;
    frames.push(stripVTControlCharacters(component.render(160).join("\n")).trim());
  }
  return { frames, render };
}

export function assertNativeResult(actual: Parameters<typeof row>[0], native: Parameters<typeof row>[0]) {
  const output = (tool: typeof actual) => {
    const { frames, render } = row(tool);
    render({ content: [{ type: "text", text: "one\ntwo\nthree\nfour\nfive\nsix" }], details: { fullOutputPath: "/output" } }, false);
    return frames[0];
  };
  assert.equal(output(actual), output(native));
}
