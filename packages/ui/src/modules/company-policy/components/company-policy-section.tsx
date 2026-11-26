import { COMPANY_POLICY_MAX_CHARS } from "api-server-api";
import { useState } from "react";

import { FormField } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { SectionHeader } from "@/components/ui/list-section";
import { Textarea } from "@/components/ui/textarea";

import { useInstallCapabilities } from "../../features/api/queries.js";
import { useSaveCompanyPolicy } from "../api/mutations.js";
import { useCompanyPolicy } from "../api/queries.js";

const HINT =
  "Rules for every agent, in plain language: who may do what, and which data may go where. Each agent with policy enforcement on follows them, together with its own description.";

const PLACEHOLDER =
  "Developers and testers may read issues, comment on them and assign them. Only testers close an issue.";

export function savedLine(policy: {
  version: number;
  updatedAt: string | null;
  updatedByEmail: string | null;
}): string | null {
  if (policy.version === 0 || policy.updatedAt === null) return null;
  const when = new Date(policy.updatedAt).toLocaleString();
  return policy.updatedByEmail
    ? `Version ${String(policy.version)}, saved ${when} by ${policy.updatedByEmail}.`
    : `Version ${String(policy.version)}, saved ${when}.`;
}

// UNIT_BOUNDARY_DESCRIPTION: the operator's card for the company security policy, shown only when the install's MCP policy service reads it. The text saves whole on Save; the line under it names the version and who saved it, so an operator can trust what is in force. The service picks a new version up without restarting any agent or gateway.
export function CompanyPolicySection() {
  const install = useInstallCapabilities().data;
  const { data: policy, isError } = useCompanyPolicy();
  const save = useSaveCompanyPolicy();
  const [draft, setDraft] = useState<string | null>(null);
  if (!install?.mcpPolicy.readsCompanyPolicy) return null;

  const saved = policy?.text ?? "";
  const value = draft ?? saved;
  const changed = draft !== null && draft.trim() !== saved;
  const line = policy ? savedLine(policy) : null;

  const submit = () => {
    if (draft === null || !changed || save.isPending) return;
    const sent = draft;
    save.mutate(
      { text: sent.trim() },
      {
        onSuccess: () =>
          setDraft((current) => (current === sent ? null : current)),
      },
    );
  };

  return (
    <section className="mb-8" data-testid="company-policy">
      <SectionHeader label="Company security policy" />
      <FormField
        label={`Enforced by ${install.mcpPolicy.name}`}
        hint={HINT}
        error={isError ? "Couldn't load the policy." : undefined}
      >
        <Textarea
          rows={6}
          value={value}
          maxLength={COMPANY_POLICY_MAX_CHARS}
          placeholder={PLACEHOLDER}
          disabled={policy === undefined}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
          }}
        />
      </FormField>
      {line && <p className="mt-2 text-xs text-muted-foreground">{line}</p>}
      {changed && (
        <div className="mt-2 flex gap-2">
          <Button size="sm" disabled={save.isPending} onClick={submit}>
            Save
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => setDraft(null)}
          >
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}
