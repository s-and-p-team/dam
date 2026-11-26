import type { CompanyPolicyService } from "api-server-api";
import { getLogger } from "../../../core/logger.js";
import type { CompanyPolicyRepository } from "../infrastructure/company-policy-repository.js";

export type CompanyPolicyForOperator = (operator: {
  sub: string;
  email: string | null;
}) => CompanyPolicyService;

// UNIT_BOUNDARY_DESCRIPTION: an operator's read and save of the company security policy. A save logs who saved which version and how long the text is, never the text.
export function createCompanyPolicyAdmin(deps: {
  repo: CompanyPolicyRepository;
}): CompanyPolicyForOperator {
  return (operator) => ({
    get: () => deps.repo.read(),
    async save({ text }) {
      const saved = await deps.repo.save(text, operator);
      getLogger().info(
        { operator: operator.sub, version: saved.version, chars: text.length },
        "company_policy.saved",
      );
      return saved;
    },
  });
}
