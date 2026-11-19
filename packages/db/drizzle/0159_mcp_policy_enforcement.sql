-- MCP policy enforcement (experimental), per agent.
-- `control.agents.mcp_policy_enforcement` is the owner's switch: the controller
-- reads it and renders the agent's gateway with a policy enforcement point that
-- sends every credentialed non-model request body to the install's external MCP
-- policy service, which allows or denies the tool call.
ALTER TABLE "control"."agents" ADD COLUMN "mcp_policy_enforcement" boolean DEFAULT false NOT NULL;