import { Locked } from "@carbon/icons-react";
import type { ToolRule } from "api-server-api";
import { match } from "ts-pattern";

import { HintTooltip, Tooltip } from "@/components/ui/tooltip";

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

/* UNIT_BOUNDARY_DESCRIPTION: what decides a row's own mode: the Agent's description, with its words; the setting of a person ("you" for the viewer, else their email); the Default of its group, by the group's title; or, for an operation without a rule of its own, its tool's rule. */
export type RuleSource =
  | { readonly kind: "description"; readonly reason: string | null }
  | {
      readonly kind: "setting";
      readonly by: "you" | string;
      readonly at: string | null;
    }
  | { readonly kind: "default"; readonly group: string }
  | { readonly kind: "tool"; readonly tool: string };

/* UNIT_BOUNDARY_DESCRIPTION: the tooltip line that names where a row's own rule comes from, in the company lines' style: "Agent description · “<its words>”", "Your setting · last changed Dec 7, 3:27 PM" or "<email>'s setting · last changed …"; null for a row that follows its Default or its tool. */
export function sourceLine(source: RuleSource): string | null {
  return match(source)
    .with({ kind: "description" }, ({ reason }) =>
      reason ? `Agent description · “${reason}”` : "Agent description",
    )
    .with({ kind: "setting" }, ({ by, at }) => {
      const whose = by === "you" ? "Your setting" : `${by}'s setting`;
      return at ? `${whose} · last changed ${at}` : whose;
    })
    .otherwise(() => null);
}

function sourceText(source: RuleSource): string {
  return match(source)
    .with({ kind: "description" }, () => "this agent's description")
    .with({ kind: "setting" }, ({ by }) =>
      by === "you" ? "your setting" : `${by}'s setting`,
    )
    .with({ kind: "default" }, ({ group }) => `the default for ${group}`)
    .with({ kind: "tool" }, ({ tool }) => `${tool}'s rule`)
    .exhaustive();
}

/* UNIT_BOUNDARY_DESCRIPTION: what a call of a covered row gets, the company rules and the row's own rule taken together, the strictest winning, and what decides the row's own rule: "In effect: blocked by this agent's description" (its words go on the source line, see `sourceLine`), "In effect: a developer or tester, allowed by your setting", with no person where no company rule is given, "In effect: asked the first time by your setting", "… asked every time by <email>'s setting", "… asked the first time by the default for tools that post or change", "… by issue_write's rule". Every covering rule must be met, and rules that need the same roles are named once, so two rules for testers give "a tester". The row's rule never loosens the company rule, so a person the company rule names gets the row's rule and anyone else is refused. */
export function inEffectLine(
  rules: readonly Pick<ShownCompanyRule, "roles">[],
  rule: ToolRule,
  source: RuleSource,
): string {
  const by = sourceText(source);
  if (rule === "block") return `In effect: blocked by ${by}`;
  const who = distinctRoleSets(rules).map(personOf).join(" and ");
  const then = match(rule)
    .with("allow", () => "allowed")
    .with("ask", () => "asked every time")
    .with("ask_once", () => "asked the first time")
    .exhaustive();
  return who
    ? `In effect: ${who}, ${then} by ${by}`
    : `In effect: ${then} by ${by}`;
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

// UNIT_BOUNDARY_DESCRIPTION: on a tool or an operation a company rule covers, the company rule as a small lock only, named "Set by the company security policy". Its tooltip, on hover and on focus, gives each distinct sentence of the covering rules once ("Company policy · only testers · “<sentence>”"), then where the row's own rule comes from (`sourceLine`), then, in bold, what is in effect, the company rules and the row's own rule taken together, with what decides that rule (see `inEffectLine`); the description's words show only here, never on the row. `testId` is the lock's; the tooltip's text takes `<testId>-tooltip`.
export function CompanyRuleIcon({
  rules,
  rule,
  source,
  testId,
}: {
  rules: readonly ShownCompanyRule[];
  rule: ToolRule;
  source: RuleSource;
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
          <SourceAndEffect rules={rules} rule={rule} source={source} />
        </span>
      }
    >
      <Locked size={12} aria-hidden />
    </HintTooltip>
  );
}

function SourceAndEffect({
  rules,
  rule,
  source,
}: {
  rules: readonly ShownCompanyRule[];
  rule: ToolRule;
  source: RuleSource;
}) {
  const line = sourceLine(source);
  return (
    <>
      {line && <span>{line}</span>}
      <strong className="font-semibold">
        {inEffectLine(rules, rule, source)}
      </strong>
    </>
  );
}

// UNIT_BOUNDARY_DESCRIPTION: on a tool or an operation with a rule of its own and no company rule that matters, a small lock, as on a row a company rule covers, named "Why this rule" so a screen reader tells it from the company's,, whose tooltip, on hover and on focus, is where the rule comes from ("Agent description · “<its words>”", "Your setting · last changed …") and, in bold, what is in effect ("In effect: blocked by this agent's description", "In effect: asked the first time by your setting"). `testId` is the button's; the tooltip's text takes `<testId>-tooltip`.
export function WhyRuleIcon({
  rule,
  source,
  testId,
}: {
  rule: ToolRule;
  source: RuleSource;
  testId: string;
}) {
  return (
    <Tooltip
      content={
        <span className="flex flex-col gap-1" data-testid={`${testId}-tooltip`}>
          <SourceAndEffect rules={[]} rule={rule} source={source} />
        </span>
      }
    >
      <button
        type="button"
        aria-label="Why this rule"
        className="inline-flex cursor-help items-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        data-testid={testId}
      >
        <Locked size={12} aria-hidden />
      </button>
    </Tooltip>
  );
}
