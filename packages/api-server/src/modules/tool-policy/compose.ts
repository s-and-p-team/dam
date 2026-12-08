import { createOpaClient } from "./infrastructure/opa-client.js";
import { createOpaToolDecisions } from "./infrastructure/opa-tool-decisions.js";

// UNIT_BOUNDARY_DESCRIPTION: the tool-access policy in the OPA sidecar, wired for the api-server: the decisions the egress gate's tool-access step asks for. The sidecar holds the policy alone; the rules travel with each question.
export function composeToolPolicy(opts: { opaUrl: string }) {
  const opa = createOpaClient({ url: opts.opaUrl });
  return { decisions: createOpaToolDecisions({ opa }) };
}
