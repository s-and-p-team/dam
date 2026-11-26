import { operatorProcedure } from "../../auth-procedures.js";
import { t } from "../../trpc.js";
import { companyPolicySaveInputSchema } from "./schemas.js";

export const companyPolicyRouter = t.router({
  get: operatorProcedure.query(({ ctx }) => ctx.companyPolicy.get()),

  save: operatorProcedure
    .input(companyPolicySaveInputSchema)
    .mutation(({ ctx, input }) => ctx.companyPolicy.save(input)),
});
