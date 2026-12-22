import type {
  ConnectionView,
  GrantToolAccess,
  GrantToolAnswer,
  GrantToolOrigin,
  ToolRule,
} from "api-server-api";
import { useState } from "react";

import {
  DialogActions,
  DialogBody,
  DialogHeader,
  Modal,
} from "@/components/modal";
import { Callout } from "@/components/ui/callout";

import { useAgentPolicyRulesForConnection } from "../../agent-policy/api/agent-rules.js";
import { useCompanyRulesForAgent } from "../../company-policy/api/agent-rules.js";
import {
  CompanyRuleNotes,
  type ShownCompanyRule,
} from "../../company-policy/components/company-rule-note.js";
import {
  useRefreshConnectionTools,
  useResetToolAnswer,
  useSetGrantToolAccess,
} from "../api/mutations.js";
import {
  answerRuleKey,
  sameAccess,
  TOOL_GROUP_TITLE,
  writesAsk,
} from "../lib/grant-tool-access.js";
import { mutationMessage } from "../lib/mutation-message.js";
import { AgentDescription } from "./agent-description.js";
import { ToolListStatus } from "./tool-list-status.js";
import {
  type ToolAnswers,
  type ToolOrigins,
  ToolRuleGroup,
} from "./tool-rule-group.js";

/* UNIT_BOUNDARY_DESCRIPTION: the rules a Restricted Agent's write tools offer: no Allow, since every write asks. Ask once stays, as a rule the description may set: on a Restricted Agent its remembered deny still refuses at once, and its remembered allow still asks. */
const RESTRICTED_WRITE_RULES: readonly ToolRule[] = [
  "ask",
  "ask_once",
  "block",
];

export interface GrantAgent {
  id: string;
  name: string;
  description?: string;
  /* UNIT_BOUNDARY_DESCRIPTION: the Agent is a Restricted Agent, whose tools that post or change always ask. */
  restricted?: boolean;
}

interface Props {
  agent: GrantAgent;
  connection: ConnectionView;
  access: GrantToolAccess;
  answers?: readonly GrantToolAnswer[];
  origins?: readonly GrantToolOrigin[];
  onClose: () => void;
}

const NO_ANSWERS: readonly GrantToolAnswer[] = [];
const NO_ORIGINS: readonly GrantToolOrigin[] = [];

// UNIT_BOUNDARY_DESCRIPTION: the dialog where the owner sets what one Agent may do with the tools of one MCP connection: a rule for the tools that read and one for the tools that post or change, each the default for its tools without their own rule, and a tool that differs from its group as an exception. Each rule is Allow, Ask always, Ask once or Block; a rule a person set says who changed it and when, and may reset to the description's rule, and Default on a tool or an operation removes its own rule (see the group); an Ask once rule shows its remembered answer, who gave it and when, with Ask again, which forgets the answer at once, apart from Save. A tool the server adds later follows the second group. At the top, the Agent's description, read-only, for reference, and the rules of the whole Agent of its own policy ("Agent policy · only testers · “…”") above the company security policy's; a tool or an operation a rule of either policy covers, where it matters, shows a lock with the rules in its tooltip, the Agent's policy's first, beside the Agent's own rule, which stays the owner's to change. Save changes this Agent's grant only, never another Agent's, and forgets the answer of every rule whose mode it changes.
export function GrantToolAccessDialog({
  agent,
  connection,
  access,
  answers = NO_ANSWERS,
  origins = NO_ORIGINS,
  onClose,
}: Props) {
  const [draft, setDraft] = useState(access);
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set());
  const restricted = agent.restricted === true;
  const save = useSetGrantToolAccess();
  const reset = useResetToolAnswer();
  const remembered: ToolAnswers = {
    answers: answers.filter(
      (answer) => !cleared.has(answerRuleKey(answer.rule)),
    ),
    saved: access,
    pending: reset.isPending,
    onAskAgain: (rule) =>
      reset.mutate(
        { agentId: agent.id, connectionId: connection.id, rule },
        {
          onSuccess: () =>
            setCleared((was) => new Set([...was, answerRuleKey(rule)])),
        },
      ),
  };
  const shownOrigins: ToolOrigins = { origins, saved: access };
  const resetError = mutationMessage(
    reset.error,
    "Couldn't forget the answer. Please try again.",
  );
  const companyRules = useCompanyRulesForAgent(agent.id, connection.id).data;
  const agentRules = useAgentPolicyRulesForConnection(
    agent.id,
    connection.id,
  ).data;
  const ofAgent = <T extends ShownCompanyRule>(rules: readonly T[] = []) =>
    rules.map((rule) => ({ ...rule, policy: "agent" as const }));
  const agentWide: readonly ShownCompanyRule[] = [
    ...ofAgent(agentRules?.agentWide),
    ...(companyRules?.agentWide ?? []),
  ];
  const toolRules = [
    ...ofAgent(agentRules?.tools),
    ...(companyRules?.tools ?? []),
  ];
  const refresh = useRefreshConnectionTools();
  const toolAccess = refresh.data ?? connection.toolAccess;
  const tools = toolAccess?.tools ?? null;
  const operations = toolAccess?.operations ?? {};
  const shown = restricted ? writesAsk(draft, tools) : draft;
  const saveError = mutationMessage(
    save.error,
    "Couldn't change the tool access. Please try again.",
  );
  const refreshError = mutationMessage(
    refresh.error,
    "the request failed. Please try again.",
  );

  const submit = async () => {
    try {
      await save.mutateAsync({
        agentId: agent.id,
        connectionId: connection.id,
        access: shown,
      });
      onClose();
    } catch {}
  };

  return (
    <Modal onClose={save.isPending ? undefined : onClose} size="md">
      <DialogHeader
        title="Tool access"
        subtitle={`${connection.name} · for ${agent.name}`}
        onClose={onClose}
        closeDisabled={save.isPending}
        closeTestId="grant-tool-access-close"
      />
      <DialogBody className="flex flex-col gap-3">
        {agent.description?.trim() && (
          <AgentDescription description={agent.description.trim()} />
        )}
        {agentWide.length > 0 && (
          <div
            className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2.5"
            data-testid="grant-tool-access-company"
          >
            <p className="mb-1 text-sm font-semibold text-foreground">
              Every tool of this agent
            </p>
            <CompanyRuleNotes
              rules={ofAgent(agentRules?.agentWide)}
              testId="grant-tool-access-agent-policy-rules"
            />
            <CompanyRuleNotes
              rules={companyRules?.agentWide ?? []}
              testId="grant-tool-access-company-rules"
            />
          </div>
        )}
        <ToolRuleGroup
          group="read"
          access={shown}
          tools={tools}
          operations={operations}
          onChange={setDraft}
          remembered={remembered}
          company={toolRules}
          agentWide={agentWide}
          origins={shownOrigins}
        />
        <ToolRuleGroup
          group="write"
          access={shown}
          tools={tools}
          operations={operations}
          onChange={setDraft}
          remembered={remembered}
          company={toolRules}
          agentWide={agentWide}
          origins={shownOrigins}
          defaultOpen
          {...(restricted ? { rules: RESTRICTED_WRITE_RULES } : {})}
        />
        {restricted && (
          <p
            className="text-sm text-muted-foreground"
            data-testid="grant-tool-access-restricted"
          >
            {`${agent.name} is restricted, so a tool that posts or changes something always asks you first.`}
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          {`A tool the server adds later follows “${TOOL_GROUP_TITLE.write}”. Ask once asks the first time and remembers the answer until someone chooses Ask again.`}
        </p>
        <ToolListStatus
          toolAccess={toolAccess}
          refreshing={refresh.isPending}
          refreshError={refreshError}
          onRefresh={() => refresh.mutate({ id: connection.id })}
        />
        {saveError && (
          <Callout tone="danger" size="sm">
            {saveError}
          </Callout>
        )}
        {resetError && (
          <Callout tone="danger" size="sm">
            {resetError}
          </Callout>
        )}
      </DialogBody>
      <DialogActions
        onCancel={onClose}
        cancelDisabled={save.isPending}
        label="Save"
        pendingLabel="Saving…"
        pending={save.isPending}
        disabled={sameAccess(shown, access)}
        onSubmit={() => void submit()}
        testId="grant-tool-access-submit"
      />
    </Modal>
  );
}
