import { TRPCError } from "@trpc/server";
import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  manageAgentsProcedure,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import { t } from "../../trpc.js";
import {
  agentPolicyGetInputSchema,
  agentPolicySaveInputSchema,
} from "./schemas.js";

export const agentPolicyRouter = t.router({
  /* UNIT_BOUNDARY_DESCRIPTION: an Agent's policy and the rules Sentry split from it, read-only. Whoever may view the Agent may read it. */
  get: readBoundAgentProcedure
    .input(agentPolicyGetInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .query(async ({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      if (!(await ctx.agents.isOwned(input.agentId)))
        throw new TRPCError({ code: "NOT_FOUND" });
      return ctx.agentPolicy.get(input);
    }),

  /* UNIT_BOUNDARY_DESCRIPTION: saves the text of an Agent's policy as a new version. Only who holds the Agent's `policy` permission, its owner, may; the rules split from it are never written here. */
  save: manageAgentsProcedure
    .input(agentPolicySaveInputSchema)
    .use(agentPermission("policy", (input) => agentTarget(input.agentId)))
    .mutation(async ({ ctx, input }) => {
      if (!(await ctx.agents.isOwned(input.agentId)))
        throw new TRPCError({ code: "NOT_FOUND" });
      return ctx.agentPolicy.save(input);
    }),
});
