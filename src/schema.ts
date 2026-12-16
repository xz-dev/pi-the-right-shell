import { Type } from "typebox";

/** Native shell inputs plus the explicit per-call escape. Descriptions match the host schema. */
export const shellInputSchema = Type.Object({
  command: Type.String({ description: "Shell command to execute" }),
  timeout: Type.Optional(Type.Number({ description: "Timeout in seconds (optional, no default timeout)" })),
  skipCheck: Type.Optional(
    Type.Boolean({
      description:
        "Skip syntax checking and private review for this call. Does not skip permission checks or replay protection.",
    }),
  ),
});

export interface ShellInput {
  command: string;
  timeout?: number;
  skipCheck?: boolean;
}

/** Fields the native backend understands. Plugin-only fields stay here. */
export function nativeShellInput(input: ShellInput): { command: string; timeout?: number } {
  return input.timeout === undefined ? { command: input.command } : { command: input.command, timeout: input.timeout };
}
