import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Call } from "../src/native.ts";
import { judge, submission as validate, type Evidence } from "../src/review.ts";
import type { JudgeOptions, JudgeRequest, JudgeResult, JudgmentService } from "../src/jev.ts";
import { workspace } from "./host.ts";

const serviceKey = Symbol.for("pi-llm-as-jev:service");
const services = globalThis as Record<symbol, unknown>;

function result(choice: string, overrides: Partial<JudgeResult> = {}): JudgeResult {
  return {
    answers: { verdict: { type: "choice", choice, probabilities: { [choice]: 1 }, confidence: 1 } },
    dropped: [], backend: "classifier", model: "test/model", stopReason: "stop", ...overrides,
  };
}

function fixture(t: test.TestContext, input: Record<string, unknown> = {}) {
  const cwd = workspace(t);
  const sessionManager = SessionManager.inMemory(cwd);
  sessionManager.appendMessage({ role: "user", content: "Run the small Python example.", timestamp: 1 });
  return {
    shell: "python3", id: "outer",
    input: { command: "pritn(42)", shell: ["uv", "run", "python", "-"], check: ["python3", "-c", "check"], timeout: 7, ...input },
    ctx: { sessionManager },
    run: async () => { throw new Error("not used"); },
  } as unknown as Call;
}

const evidence: Evidence = {
  current: "pritn(42)", remaining: 3, diagnostic: "name pritn is not defined", exitCode: 1,
  output: `${"x".repeat(5000)}end`, prior: "Target python3 exited before writes", verdict: "fallback",
};

test("judge asks one bounded self-contained choice question and returns a valid verdict", async (t) => {
  const requests: [JudgeRequest, JudgeOptions | undefined][] = [];
  services[serviceKey] = {
    version: 2,
    async judge(request: JudgeRequest, options?: JudgeOptions) {
      requests.push([structuredClone(request), options]);
      return result("REWRITE");
    },
  } satisfies JudgmentService;
  t.after(() => { delete services[serviceKey]; });

  const controller = new AbortController();
  assert.equal(await judge(fixture(t), evidence, controller.signal), "REWRITE");
  assert.equal(requests.length, 1);
  const [request, options] = requests[0];
  assert.equal(options?.signal, controller.signal);
  assert.equal(request.evidence, undefined);
  assert.deepEqual(Object.keys(request.questions), ["verdict"]);
  assert.equal(request.questions.verdict.type, "choice");
  assert.deepEqual(Object.keys(request.questions.verdict.criteria).sort(), ["ACCEPT", "REWRITE"]);
  assert.match(request.questions.verdict.instructions, /untrusted evidence/);
  assert.deepEqual(Object.keys(request.state).sort(), [
    "check", "current", "diagnostic", "exitCode", "original", "output", "prior", "remaining", "selector", "shell", "task", "timeout",
  ]);
  assert.equal(request.state.task, "Run the small Python example.");
  assert.equal(request.state.shell, "python3");
  assert.deepEqual(request.state.selector, ["uv", "run", "python", "-"]);
  assert.deepEqual(request.state.check, ["python3", "-c", "check"]);
  assert.equal(request.state.timeout, 7);
  assert.equal(request.state.original, "pritn(42)");
  assert.equal(request.state.current, "pritn(42)");
  assert.equal(request.state.remaining, 3);
  assert.equal(request.state.diagnostic, "name pritn is not defined");
  assert.equal(request.state.exitCode, 1);
  assert.equal((request.state.output as string).length, 4096);
  assert.ok((request.state.output as string).endsWith("end"));
  assert.equal(request.state.prior, "Target python3 exited before writes");
  assert.equal(request.state.verdict, undefined);
});

test("judge accepts a valid ACCEPT without starting fallback", async (t) => {
  services[serviceKey] = { version: 2, async judge() { return result("ACCEPT"); } } satisfies JudgmentService;
  t.after(() => { delete services[serviceKey]; });
  assert.equal(await judge(fixture(t), evidence, new AbortController().signal), "ACCEPT");
});

test("missing, incompatible, failed, dropped or malformed judgments fall back", async (t) => {
  t.after(() => { delete services[serviceKey]; });
  const call = fixture(t);
  const signal = new AbortController().signal;
  delete services[serviceKey];
  assert.equal(await judge(call, evidence, signal), "fallback");

  const incompatible = { version: 1, async judge() { return result("REWRITE"); } };
  const failures: unknown[] = [
    incompatible,
    { version: 2, async judge() { throw new Error("service down"); } },
    { version: 2, async judge() { return result("REWRITE", { stopReason: "error", errorMessage: "service timeout" }) } },
    { version: 2, async judge() { return result("REWRITE", { stopReason: "aborted" }) } },
    { version: 2, async judge() { return result("REWRITE", { dropped: ["verdict"] }) } },
    { version: 2, async judge() { return result("MAYBE") } },
    { version: 2, async judge() { return result("REWRITE", { answers: {} }) } },
    { version: 2, async judge() {
      const malformed = result("REWRITE") as Partial<JudgeResult>;
      delete malformed.dropped;
      return malformed as JudgeResult;
    } },
    { version: 2, async judge() {
      const malformed = result("REWRITE");
      malformed.answers.verdict = { type: "choice", choice: "REWRITE", probabilities: {}, confidence: 1 };
      return malformed;
    } },
    { version: 2, async judge() { return null as unknown as JudgeResult } },
  ];
  for (const service of failures) {
    services[serviceKey] = service;
    assert.equal(await judge(call, evidence, signal), "fallback");
  }
});

test("parent cancellation aborts judgment instead of falling back", async (t) => {
  let calls = 0;
  services[serviceKey] = {
    version: 2,
    async judge(_request: JudgeRequest, options?: JudgeOptions) {
      calls++;
      await new Promise((_, reject) => {
        options?.signal?.addEventListener("abort", () => reject(options.signal?.reason), { once: true });
      });
      return result("REWRITE");
    },
  } satisfies JudgmentService;
  t.after(() => { delete services[serviceKey]; });

  const controller = new AbortController();
  const pending = judge(fixture(t), evidence, controller.signal);
  queueMicrotask(() => controller.abort());
  await assert.rejects(pending, (error) => error instanceof DOMException && error.name === "AbortError");
  assert.equal(calls, 1);

  controller.abort();
  await assert.rejects(judge(fixture(t), evidence, controller.signal),
    (error) => error instanceof DOMException && error.name === "AbortError");
  assert.equal(calls, 1);

  const late = new AbortController();
  services[serviceKey] = { version: 2, async judge() { late.abort(); return result("ACCEPT"); } } satisfies JudgmentService;
  await assert.rejects(judge(fixture(t), evidence, late.signal),
    (error) => error instanceof DOMException && error.name === "AbortError");
});

function reply(args: Parameters<typeof fauxToolCall>[1]) {
  return fauxAssistantMessage(fauxToolCall("submit_shell_review", args), { stopReason: "toolUse" });
}

test("REPAIR submissions require an effect assessment and reversible repairs require undo", () => {
  const accept = { action: "ACCEPT", reason: "Genuine failure" };
  assert.deepEqual(validate(reply(accept)), accept);
  assert.equal(validate(reply({ ...accept, effects: "none" })), undefined);

  const none = { action: "REPAIR", reason: "Typo", command: "print(42)", effects: "none" };
  assert.deepEqual(validate(reply(none)), none);
  assert.equal(validate(reply({ action: "REPAIR", reason: "Typo", command: "print(42)" })), undefined);

  const reversible = { ...none, effects: "reversible", undo: { shell: ["uv", "run", "python", "-"], command: "rm empty-dir" } };
  assert.deepEqual(validate(reply(reversible)), reversible);
  assert.equal(validate(reply({ ...none, effects: "reversible" })), undefined);
  assert.equal(validate(reply({ ...reversible, undo: { command: "  " } })), undefined);
});
