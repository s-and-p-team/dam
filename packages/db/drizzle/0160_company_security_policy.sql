-- The organization's company security policy: plain-language rules an operator
-- writes once for every Agent, which the install's MCP policy service reads and
-- enforces on each tool call. One row; version counts the saves.
CREATE TABLE "company_security_policy" (
	"id" text PRIMARY KEY NOT NULL,
	"text" text NOT NULL,
	"version" integer NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" text NOT NULL,
	"updated_by_email" text
);
