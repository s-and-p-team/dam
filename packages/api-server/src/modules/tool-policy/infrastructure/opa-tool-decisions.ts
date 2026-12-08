import { z } from "zod";
import type { OpaClient } from "./opa-client.js";

export const TOOL_ACCESS_DECISION_PATH = "dam/tool_access/decision";

const decisionSchema = z.object({
  verdict: z.enum(["allow", "ask", "deny"]),
  reason: z.string(),
  rules: z.array(z.looseObject({ connection: z.string() })),
});

type Decision =
  | {
      readonly kind: "decided";
      readonly verdict: "allow" | "ask" | "deny";
      readonly reason: string;
      readonly connections: readonly string[];
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: asks the OPA sidecar's tool-access policy for the decision on one tool call, and fails closed. A sidecar that cannot be reached and an answer that is not a decision (a question without rules gives none) are each undecided, which the gate refuses. */
export function createOpaToolDecisions(deps: { opa: OpaClient }): {
  decide(query: object): Promise<Decision>;
} {
  return {
    async decide(query) {
      let answer: unknown;
      try {
        answer = await deps.opa.evaluate(TOOL_ACCESS_DECISION_PATH, query);
      } catch (err) {
        return {
          kind: "undecided",
          reason: `the tool-access policy could not be reached: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
      const parsed = decisionSchema.safeParse(answer);
      if (!parsed.success)
        return {
          kind: "undecided",
          reason: "the tool-access policy gave no decision",
        };
      const decision = parsed.data;
      return {
        kind: "decided",
        verdict: decision.verdict,
        reason: decision.reason,
        connections: decision.rules.map((rule) => rule.connection),
      };
    },
  };
}
