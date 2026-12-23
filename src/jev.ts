/** Minimal copy of the pi-llm-as-jev v2 public client contract used here. */
export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | JsonObject;
export type JsonObject = { [key: string]: JsonValue };

export interface ClassifierChoiceQuestion {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
}

export interface ClassifierChoiceAnswer {
  type: "choice";
  choice: string;
  probabilities: Record<string, number>;
  confidence: number;
}

export interface ClassifierScoreAnswer {
  type: "score";
  score: number;
  confidence: number;
}

export interface ClassifierBoolAnswer {
  type: "bool";
  probability: number;
}

export type ClassifierAnswer = ClassifierChoiceAnswer | ClassifierScoreAnswer | ClassifierBoolAnswer;

export interface JudgeRequest {
  state: JsonObject;
  questions: Record<string, ClassifierChoiceQuestion>;
  evidence?: never;
}

export interface JudgeOptions {
  signal?: AbortSignal;
}

export interface JudgeResult {
  answers: Record<string, ClassifierAnswer>;
  dropped: string[];
  backend: "classifier" | "llm";
  model: string;
  stopReason: "stop" | "error" | "aborted";
  errorMessage?: string;
}

export interface JudgmentService {
  version: 2;
  judge(req: JudgeRequest, opts?: JudgeOptions): Promise<JudgeResult>;
}

const SERVICE_KEY = Symbol.for("pi-llm-as-jev:service");

export function getJudgmentService(): JudgmentService | undefined {
  return (globalThis as Record<symbol, JudgmentService | undefined>)[SERVICE_KEY];
}
