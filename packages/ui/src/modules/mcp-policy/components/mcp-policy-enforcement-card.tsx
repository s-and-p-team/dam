import { Switch } from "@/components/ui/switch";
import { ToggleRow } from "@/components/ui/toggle-row";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import {
  confirmMcpPolicyCheckRestart,
  confirmMcpPolicyEnforcementRestart,
} from "../../egress-rules/gateway-restart.js";
import {
  useFeatures,
  useInstallCapabilities,
} from "../../features/api/queries.js";
import {
  useSetMcpPolicyChecks,
  useSetMcpPolicyEnforcement,
} from "../api/mutations.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the agent's experimental MCP policy enforcement in its network settings, shown only to an owner with the `mcp-policy-enforcement` feature on: the switch that makes its gateway send each MCP tool call to the install's policy service, which allows or denies it, and a switch for each check the install's policy service offers (Helm controller.mcpPolicy.checks), each on until the owner turns it off. The checks can be set before enforcement is turned on, so it starts with exactly the chosen ones. While enforcement is on, any switch restarts the gateway, so it asks first, as web search control does; with it off, a check changes nothing until it is turned on, and asks nothing.
 */
export function McpPolicyEnforcementCard({ agent }: { agent: AgentView }) {
  const { data: flags } = useFeatures();
  const showConfirm = useStore((s) => s.showConfirm);
  const setEnforcement = useSetMcpPolicyEnforcement();
  const setChecks = useSetMcpPolicyChecks();
  const { data: install } = useInstallCapabilities();
  if (!flags?.["mcp-policy-enforcement"]) return null;
  const checks = install?.mcpPolicyChecks ?? [];
  const disabled =
    (setChecks.isPending
      ? setChecks.variables.mcpPolicyDisabledChecks
      : undefined) ?? agent.mcpPolicyDisabledChecks;

  const toggleCheck = async (id: string, label: string, next: boolean) => {
    // A check changes the gateway only while enforcement is on: off, it is a setting for later.
    if (on && !(await confirmMcpPolicyCheckRestart(showConfirm, label, next))) return;
    const off = next ? disabled.filter((c) => c !== id) : [...disabled, id];
    setChecks.mutate({ id: agent.id, mcpPolicyDisabledChecks: off });
  };

  const editable = holds(agent.access, "egressRules");
  const on =
    (setEnforcement.isPending
      ? setEnforcement.variables.mcpPolicyEnforcement
      : undefined) ?? agent.mcpPolicyEnforcement;

  const toggle = async (next: boolean) => {
    if (!(await confirmMcpPolicyEnforcementRestart(showConfirm, next))) return;
    setEnforcement.mutate({ id: agent.id, mcpPolicyEnforcement: next });
  };

  return (
    <section
      data-testid="mcp-policy-enforcement"
      className="mt-4 flex flex-col gap-3 rounded-md border border-border bg-background px-3 py-2.5"
    >
      <ToggleRow
        className="w-full gap-3"
        title="MCP policy enforcement"
        description={
          <>
            Send each MCP tool call the agent makes to your install&apos;s
            policy service, which allows or denies it by the tool and its
            arguments, after the agent&apos;s network rules. Covers MCP servers
            and other connections the gateway adds a credential to; model calls
            are not checked. Experimental.
          </>
        }
        control={
          <Switch
            className="mt-0.5"
            checked={on}
            disabled={!editable || setEnforcement.isPending}
            onCheckedChange={(next) => void toggle(next)}
            label="MCP policy enforcement"
          />
        }
      />
      {checks.length > 0 && (
        <div
          data-testid="mcp-policy-checks"
          className="ml-4 flex flex-col gap-2 border-l border-border pl-4"
        >
          {checks.map((check) => (
            <ToggleRow
              key={check.id}
              className="w-full gap-3"
              title={check.label}
              description={check.description}
              control={
                <Switch
                  className="mt-0.5"
                  checked={!disabled.includes(check.id)}
                  disabled={!editable || setChecks.isPending}
                  onCheckedChange={(next) =>
                    void toggleCheck(check.id, check.label, next)
                  }
                  label={check.label}
                />
              }
            />
          ))}
        </div>
      )}
    </section>
  );
}
