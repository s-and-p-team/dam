import type { Db } from "db";
import { createCompanyPolicyRepository } from "./infrastructure/company-policy-repository.js";
import { createCompanyPolicyAdmin } from "./services/company-policy-service.js";

export function composeCompanyPolicyModule(deps: { db: Db }) {
  const repo = createCompanyPolicyRepository(deps.db);
  return {
    forOperator: createCompanyPolicyAdmin({ repo }),
    read: () => repo.read(),
  };
}
