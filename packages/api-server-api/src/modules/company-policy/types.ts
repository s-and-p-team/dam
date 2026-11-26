import type { z } from "zod";
import type {
  companyPolicySaveInputSchema,
  companyPolicySchema,
} from "./schemas.js";

export type CompanyPolicy = z.infer<typeof companyPolicySchema>;
export type CompanyPolicySaveInput = z.infer<
  typeof companyPolicySaveInputSchema
>;

// UNIT_BOUNDARY_DESCRIPTION: the operator's hold on the company security policy: plain-language rules written once for every Agent, which the install's MCP policy service reads and enforces on each tool call. A save replaces the text and counts up the version, so the service sees each change once; empty text means no company rules. Before any save the version is 0.
export interface CompanyPolicyService {
  get(): Promise<CompanyPolicy>;
  save(input: CompanyPolicySaveInput): Promise<CompanyPolicy>;
}
