import { Locked } from "@carbon/icons-react";
import type { ToolRule } from "api-server-api";
import { match } from "ts-pattern";

import { HintTooltip } from "@/components/ui/tooltip";

/* UNIT_BOUNDARY_DESCRIPTION: a company rule as one tool access row shows it: the policy's sentence and the roles any one of which a person must hold. */
export interface ShownCompanyRule {
  readonly text: string;
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: who a company rule leaves a call to, as its label says it: "Company policy · only testers", "Company policy · only developers or testers". */
export function companyRuleLabel(
  rule: Pick<ShownCompanyRule, "roles">,
): string {
  return `Company policy · only ${rule.roles.map((role) => `${role}s`).join(" or ")}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the accessible name of the owner's own control on a row a company rule covers, so a screen reader tells it from the company's: "Your rule for add_issue_comment", "Your rule for issue_write close". */
export function ownRuleLabel(scope: string): string {
  return `Your rule for ${scope}`;
}

function personOf(rule: Pick<ShownCompanyRule, "roles">): string {
  const roles = rule.roles.join(" or ");
  return `${/^[aeiou]/i.test(roles) ? "an" : "a"} ${roles}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what a call of a covered row gets, the company rules and the owner's own rule taken together, the strictest winning: "In effect: a developer or tester, allowed", "… and you're asked every time", "… and you're asked the first time", or "In effect: blocked". The owner's rule never loosens the company rule, so a person the company rule names gets the owner's rule and anyone else is refused. */
export function inEffectLine(
  rules: readonly Pick<ShownCompanyRule, "roles">[],
  rule: ToolRule,
): string {
  if (rule === "block") return "In effect: blocked";
  const who = rules.map(personOf).join(" and ");
  const then = match(rule)
    .with("allow", () => "allowed")
    .with("ask", () => "and you're asked every time")
    .with("ask_once", () => "and you're asked the first time")
    .exhaustive();
  return `In effect: ${who}, ${then}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the company security policy's rules on one row of an Agent's tool access, read-only: a lock, who the rule leaves the call to, the policy's sentence, quoted, and that it can't be changed here, with no control. The Agent's own rule beside it stays the owner's to change; the company rule still limits the call to the people it names, and only the policy's text changes it.
export function CompanyRuleNotes({
  rules,
  testId,
}: {
  rules: readonly ShownCompanyRule[];
  testId: string;
}) {
  if (rules.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1" data-testid={testId}>
      {rules.map((rule, i) => (
        <li
          key={`${String(i)}-${rule.text}`}
          className="flex items-start gap-1.5 text-xs text-muted-foreground"
          data-testid={`${testId}-${String(i)}`}
        >
          <Locked
            size={12}
            className="mt-0.5 shrink-0"
            aria-label="Set by the company security policy"
          />
          <span className="break-words">
            <span className="font-medium text-foreground">
              {companyRuleLabel(rule)}
            </span>
            {` · “${rule.text}” · can't be changed here`}
          </span>
        </li>
      ))}
    </ul>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: on a tool or an operation a company rule covers, the company rule as a small lock only, named "Set by the company security policy". Its tooltip, on hover and on focus, gives each covering rule ("Company policy · only testers · “<sentence>”") and what is in effect, the company rules and the owner's own rule taken together. `testId` is the lock's; the tooltip's text takes `<testId>-tooltip`.
export function CompanyRuleIcon({
  rules,
  rule,
  testId,
}: {
  rules: readonly ShownCompanyRule[];
  rule: ToolRule;
  testId: string;
}) {
  if (rules.length === 0) return null;
  return (
    <HintTooltip
      label="Set by the company security policy"
      data-testid={testId}
      className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      content={
        <span className="flex flex-col gap-1" data-testid={`${testId}-tooltip`}>
          {rules.map((shown, i) => (
            <span key={`${String(i)}-${shown.text}`}>
              {`${companyRuleLabel(shown)} · “${shown.text}”`}
            </span>
          ))}
          <span className="font-medium">{inEffectLine(rules, rule)}</span>
        </span>
      }
    >
      <Locked size={12} aria-hidden />
    </HintTooltip>
  );
}
