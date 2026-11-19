import { useMutation } from "@tanstack/react-query";

import { trpc } from "../../../trpc.js";
import { agentsKeys } from "../../agents/api/queries.js";

export function useSetMcpPolicyEnforcement() {
  return useMutation({
    ...trpc.agents.setMcpPolicyEnforcement.mutationOptions(),
    meta: {
      invalidates: [agentsKeys.listWithChannels()],
      errorToast: "Couldn't change the MCP policy enforcement",
    },
  });
}

export function useSetMcpPolicyChecks() {
  return useMutation({
    ...trpc.agents.setMcpPolicyChecks.mutationOptions(),
    meta: {
      invalidates: [agentsKeys.listWithChannels()],
      errorToast: "Couldn't change the policy checks",
    },
  });
}
