export const GATEWAY_RESTART_TITLE = "Restart network access?";

export const AGENT_KEEPS_RUNNING =
  "The agent keeps running — its outbound requests are briefly interrupted.";

export function describeMcpPolicyCheckRestart(
  label: string,
  on: boolean,
): string {
  return `Network access restarts (~5–15s) to ${on ? "start" : "stop"} applying ${label} to the agent's MCP tool calls. ${AGENT_KEEPS_RUNNING}`;
}

export function describeMcpPolicyEnforcementRestart(on: boolean): string {
  return `Network access restarts (~5–15s) to ${on ? "start" : "stop"} sending the agent's MCP tool calls to the policy service. ${AGENT_KEEPS_RUNNING}`;
}

export function describeWebSearchControlRestart(
  on: boolean,
  storedRuleLabel?: string,
): string {
  const restart = `Network access restarts (~5–15s) to ${on ? "start" : "stop"} reading the agent's model requests for web searches. ${AGENT_KEEPS_RUNNING}`;
  if (!on || !storedRuleLabel) return restart;
  return `${restart} The agent's stored web search rule, "${storedRuleLabel}", then answers every search without asking you. Change it under "When the agent searches".`;
}
