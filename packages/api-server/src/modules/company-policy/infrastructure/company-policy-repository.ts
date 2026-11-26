import { companySecurityPolicy, type Db, sql } from "db";
import type { CompanyPolicy } from "api-server-api";

const ROW_ID = "company";

export interface CompanyPolicyRepository {
  read(): Promise<CompanyPolicy>;
  save(
    text: string,
    by: { sub: string; email: string | null },
  ): Promise<CompanyPolicy>;
}

const NONE: CompanyPolicy = {
  text: "",
  version: 0,
  updatedAt: null,
  updatedByEmail: null,
};

// UNIT_BOUNDARY_DESCRIPTION: the company security policy in Postgres, one row. A save writes the text and counts up the version in one upsert, so two saves at once give two versions and the later text wins whole; before any save the policy is empty at version 0.
export function createCompanyPolicyRepository(db: Db): CompanyPolicyRepository {
  const toPolicy = (row: typeof companySecurityPolicy.$inferSelect) => ({
    text: row.text,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    updatedByEmail: row.updatedByEmail,
  });
  return {
    async read() {
      const [row] = await db.select().from(companySecurityPolicy).limit(1);
      return row ? toPolicy(row) : NONE;
    },
    async save(text, by) {
      const [row] = await db
        .insert(companySecurityPolicy)
        .values({
          id: ROW_ID,
          text,
          version: 1,
          updatedBy: by.sub,
          updatedByEmail: by.email,
        })
        .onConflictDoUpdate({
          target: companySecurityPolicy.id,
          set: {
            text,
            version: sql`${companySecurityPolicy.version} + 1`,
            updatedAt: sql`now()`,
            updatedBy: by.sub,
            updatedByEmail: by.email,
          },
        })
        .returning();
      return toPolicy(row!);
    },
  };
}
