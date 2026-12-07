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

function roleSetOf(roles: readonly string[]): readonly string[] {
  return [...new Set(roles)];
}

function roleSetKey(roles: readonly string[]): string {
  return JSON.stringify([...roleSetOf(roles)].sort());
}

/* UNIT_BOUNDARY_DESCRIPTION: the distinct role sets of some company rules, each set without repeats, in the order they first come: two rules that need the same roles need them once. */
function distinctRoleSets(
  rules: readonly Pick<ShownCompanyRule, "roles">[],
): readonly (readonly string[])[] {
  const sets = new Map<string, readonly string[]>();
  for (const rule of rules) {
    const key = roleSetKey(rule.roles);
    if (!sets.has(key)) sets.set(key, roleSetOf(rule.roles));
  }
  return [...sets.values()];
}

/* UNIT_BOUNDARY_DESCRIPTION: a company policy sentence as a row shows it once, with the distinct role sets of every rule split from it. */
export interface ShownSentence {
  readonly text: string;
  readonly roleSets: readonly (readonly string[])[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the rules of one row by sentence, each distinct sentence once, in the order they first come, merging the rules that share it, such as an operation's rule and the Agent's rule split from the same sentence. */
export function sentencesOf(
  rules: readonly ShownCompanyRule[],
): readonly ShownSentence[] {
  const byText = new Map<string, ShownCompanyRule[]>();
  for (const rule of rules)
    byText.set(rule.text, [...(byText.get(rule.text) ?? []), rule]);
  return [...byText].map(([text, same]) => ({
    text,
    roleSets: distinctRoleSets(same),
  }));
}

function sentenceLabel(sentence: ShownSentence): string {
  return sentence.roleSets
    .map((roles) => companyRuleLabel({ roles }))
    .join(" and ");
}

function personOf(roles: readonly string[]): string {
  const named = roles.join(" or ");
  return `${/^[aeiou]/i.test(named) ? "an" : "a"} ${named}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: what a call of a covered row gets, the company rules and the owner's own rule taken together, the strictest winning: "In effect: a developer or tester, allowed", "… and you're asked every time", "… and you're asked the first time", or "In effect: blocked". Every covering rule must be met, and rules that need the same roles are named once, so two rules for testers give "a tester". The owner's rule never loosens the company rule, so a person the company rule names gets the owner's rule and anyone else is refused. */
export function inEffectLine(
  rules: readonly Pick<ShownCompanyRule, "roles">[],
  rule: ToolRule,
): string {
  if (rule === "block") return "In effect: blocked";
  const who = distinctRoleSets(rules).map(personOf).join(" and ");
  const then = match(rule)
    .with("allow", () => "allowed")
    .with("ask", () => "and you're asked every time")
    .with("ask_once", () => "and you're asked the first time")
    .exhaustive();
  return `In effect: ${who}, ${then}`;
}

// UNIT_BOUNDARY_DESCRIPTION: the company security policy's rules on one row of an Agent's tool access, read-only, each distinct sentence once: a lock, who the rule leaves the call to, the policy's sentence, quoted, and that it can't be changed here, with no control. The Agent's own rule beside it stays the owner's to change; the company rule still limits the call to the people it names, and only the policy's text changes it.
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
      {sentencesOf(rules).map((sentence, i) => (
        <li
          key={`${String(i)}-${sentence.text}`}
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
              {sentenceLabel(sentence)}
            </span>
            {` · “${sentence.text}” · can't be changed here`}
          </span>
        </li>
      ))}
    </ul>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: on a tool or an operation a company rule covers, the company rule as a small lock only, named "Set by the company security policy". Its tooltip, on hover and on focus, gives each distinct sentence of the covering rules once ("Company policy · only testers · “<sentence>”") and what is in effect, the company rules and the owner's own rule taken together. `testId` is the lock's; the tooltip's text takes `<testId>-tooltip`.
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
          {sentencesOf(rules).map((sentence, i) => (
            <span key={`${String(i)}-${sentence.text}`}>
              {`${sentenceLabel(sentence)} · “${sentence.text}”`}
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
