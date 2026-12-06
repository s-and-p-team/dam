import { TRPCError } from "@trpc/server";
import {
  agentPermission,
  agentTarget,
  checkAgentBinding,
  operatorProcedure,
  readBoundAgentProcedure,
} from "../../auth-procedures.js";
import { t } from "../../trpc.js";
import {
  companyPolicySaveInputSchema,
  companyRulesForAgentInputSchema,
} from "./schemas.js";

export const companyPolicyRouter = t.router({
  get: operatorProcedure.query(({ ctx }) => ctx.companyPolicy.get()),

  save: operatorProcedure
    .input(companyPolicySaveInputSchema)
    .mutation(({ ctx, input }) => ctx.companyPolicy.save(input)),

  /* UNIT_BOUNDARY_DESCRIPTION: the company rules that decide one Agent's calls on one of its Connections, for its tool access, read-only. Whoever may view the Agent may read them; nothing here changes a rule. */
  forAgent: readBoundAgentProcedure
    .input(companyRulesForAgentInputSchema)
    .use(agentPermission("view", (input) => agentTarget(input.agentId)))
    .query(async ({ ctx, input }) => {
      checkAgentBinding(ctx, input.agentId);
      if (!(await ctx.agents.isOwned(input.agentId)))
        throw new TRPCError({ code: "NOT_FOUND" });
      return ctx.companyRules.forAgent(input);
    }),
});
