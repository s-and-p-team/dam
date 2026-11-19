-- The MCP policy checks an owner turned off for an agent (experimental),
-- comma-separated ids of the install's controller.mcpPolicy.checks. Empty:
-- every check applies. The controller names the applying checks to the
-- policy service on each request.
ALTER TABLE "control"."agents" ADD COLUMN "mcp_policy_disabled_checks" text DEFAULT '' NOT NULL;