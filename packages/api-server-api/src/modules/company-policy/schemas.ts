import { z } from "zod";

export const COMPANY_POLICY_MAX_CHARS = 8000;

export const companyPolicySchema = z.object({
  text: z.string(),
  version: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
  updatedByEmail: z.string().nullable(),
});

export const companyPolicySaveInputSchema = z.object({
  text: z
    .string()
    .trim()
    .max(
      COMPANY_POLICY_MAX_CHARS,
      `the policy is at most ${COMPANY_POLICY_MAX_CHARS} characters`,
    ),
});
