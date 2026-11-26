import { Switch } from "@/components/ui/switch";
import { ToggleRow } from "@/components/ui/toggle-row";

import { useStore } from "../../../store.js";
import type { AgentView } from "../../../types.js";
import { holds } from "../../agents/lib/agent-permissions.js";
import { confirmMcpPolicyEnforcementRestart } from "../../egress-rules/gateway-restart.js";
import {
  useFeatures,
  useInstallCapabilities,
} from "../../features/api/queries.js";
import { useSetMcpPolicyEnforcement } from "../api/mutations.js";

/**
 * UNIT_BOUNDARY_DESCRIPTION: the agent's experimental MCP policy enforcement in its network settings, shown only to an owner with the `mcp-policy-enforcement` feature on: the switch that makes its gateway send each MCP tool call to the install's policy service, which allows or denies it. Turning it on or off restarts the gateway, so it asks first, as web search control does.
 */
export function McpPolicyEnforcementCard({ agent }: { agent: AgentView }) {
  const { data: flags } = useFeatures();
  const policy = useInstallCapabilities().data?.mcpPolicy;
  const showConfirm = useStore((s) => s.showConfirm);
  const setEnforcement = useSetMcpPolicyEnforcement();
  if (!flags?.["mcp-policy-enforcement"]) return null;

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
        title={policy?.name ?? "MCP policy enforcement"}
        description={
          policy?.description ?? (
            <>
              Send each MCP tool call the agent makes to your install&apos;s
              policy service, which allows or denies it by the tool and its
              arguments, after the agent&apos;s network rules. Covers MCP
              servers and other connections the gateway adds a credential to;
              model calls are not checked. Experimental.
            </>
          )
        }
        control={
          <Switch
            className="mt-0.5"
            checked={on}
            disabled={!editable || setEnforcement.isPending}
            onCheckedChange={(next) => void toggle(next)}
            label={policy?.name ?? "MCP policy enforcement"}
          />
        }
      />
    </section>
  );
}
