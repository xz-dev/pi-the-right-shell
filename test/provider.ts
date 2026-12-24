// Offline CLI probe: use the host loader, provider pipeline, tool hooks and real shell.
import { createAssistantMessageEventStream, fauxAssistantMessage, fauxToolCall, getCurrentTools, registerSessionResourceCleanup } from "@earendil-works/pi-ai";
import { VERSION, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

export default function probe(pi: ExtensionAPI) {
  const emit = (data: unknown) => { process.stderr.write(`PROBE:${JSON.stringify(data)}\n`); };
  const phase = process.env.SHELL_PROBE_PHASE;
  const timers = new Map<string, NodeJS.Timeout>();
  if (phase === "cleanup") {
    registerSessionResourceCleanup(id => {
      if (id && timers.has(id)) {
        clearTimeout(timers.get(id));
        timers.delete(id);
      }
    });
    pi.on("agent_settled", () => emit({ settled: Date.now(), retained: timers.size, reviews }));
  }
  let offset: number | undefined = 1;
  const commands = ["prnitf 'ok", "false", "echo one >> log ; prnitf no"];
  let turn = 0, reviews = 0, judgments = 0;
  let owned = false;
  pi.on("session_start", () => {
    const tools = pi.getAllTools();
    owned = pi.getActiveTools().includes("process_list");
    const active = pi.getActiveTools();
    emit({ version: VERSION, owned, wrapped: active.includes("shell") && !active.includes("bash") && !active.includes("powershell") &&
      JSON.stringify(tools.find((t) => t.name === "shell")?.parameters).includes("skipCheck"), native: active.includes("bash"),
      history: tools.some((t) => t.name === "shell_history") });
  });
  pi.on("tool_execution_end", (e) => {
    if (!e.parentToolCallId) emit({ id: e.toolCallId, error: e.isError, result: e.result });
    if (phase === "resume" && e.toolName === "shell_history") {
      const next = /offset=(\d+)/.exec(e.result.content[0].text);
      offset = next ? Number(next[1]) : undefined;
    }
  });
  pi.registerTool({ name: "probe_ownership", label: "Probe", description: "Check fork process tracking",
    parameters: Type.Object({}), async execute(_id, _input, _signal, _update, ctx) {
      for (const input of [{ command: "sleep 8" }, { shell: ["sleep", "9"], command: "" }]) {
      const abort = new AbortController();
      const task = ctx.executeTool("shell", input, { signal: abort.signal });
      let tracked = false;
      try {
        for (let i = 0; i < 10 && !tracked; i++) {
          await new Promise((resolve) => setTimeout(resolve, 50));
          const list = await ctx.executeTool("process_list", {});
          tracked = JSON.stringify(list.result.content).includes(input.shell ? "sleep 9" : "sleep 8");
        }
      } finally { abort.abort(); }
      const stopped = await task;
      emit({ tracked, cancelled: stopped.isError, message: stopped.result.content, direct: !!input.shell });
      }
      return { content: [{ type: "text", text: "probe complete" }], details: {} };
    } });
  pi.registerProvider("right-shell-test", {
    baseUrl: "http://127.0.0.1:1", apiKey: "offline", api: "right-shell-test",
    models: [{ id: "script", name: "script", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 2048,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context, options) {
      const stream = createAssistantMessageEventStream();
      const tools = getCurrentTools(context.messages);
      let call;
      if (tools.some((tool) => tool.name === "answer")) {
        const choice = judgments++ === 2 ? "ACCEPT" : "REWRITE";
        call = fauxToolCall("answer", { choice });
      } else if (tools.some((tool) => tool.name === "submit_shell_review")) {
        if (phase === "cleanup" && options?.sessionId && !timers.has(options.sessionId)) {
          timers.set(options.sessionId, setTimeout(() => {}, 8000));
          emit({ opened: options.sessionId });
        }
        const command = ["prnitf ok", "printf ok", ...(judgments ? [] : [undefined]), "echo one >> log ; printf no"][reviews++];
        call = fauxToolCall("submit_shell_review", command ? { action: "REPAIR", reason: "Typo", command,
          effects: command.startsWith("echo") ? "unknown" : "none" } : { action: "ACCEPT", reason: "Expected failure" });
      } else if (phase === "cleanup" && turn++ === 0) {
        call = fauxToolCall("shell", { command: commands[0] }, { id: "probe-cleanup" });
      } else if (phase === "resume" && offset && turn++ < 15) {
        call = fauxToolCall("shell_history", { toolCallId: "probe-0", offset, maxTokens: 80 }, { id: `page-${offset}` });
      } else if (phase === "load") {
        const i = turn++;
        if (i < commands.length) call = fauxToolCall("shell", { command: commands[i] }, { id: `probe-${i}` });
        else if (i === 3) call = fauxToolCall("shell_history", {}, { id: "history" });
        else if (i === 4 && owned) call = fauxToolCall("probe_ownership", {}, { id: "ownership" });
        else emit({ judgments, reviews });
      }
      const reason = call ? "toolUse" : "stop";
      const message = { ...fauxAssistantMessage(call ?? "done", { stopReason: reason }), api: model.api, model: model.id, provider: model.provider };
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason, message });
      stream.end(message);
      return stream;
    },
  });
}
