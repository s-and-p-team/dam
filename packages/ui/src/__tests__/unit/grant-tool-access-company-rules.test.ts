// @vitest-environment happy-dom
// TEST_OVERVIEW: the company security policy's rules in an Agent's Tool access dialog, read-only. A rule of the whole Agent shows once at the top, with a lock, who it leaves the call to ("Company policy · only testers"), the policy's sentence quoted and "can't be changed here". On a tool or an operation a company rule covers, a rule of the whole Agent included, the row shows only a small lock named "Set by the company security policy", whose tooltip gives the rule ("Company policy · only testers · “<sentence>”") and what is in effect, the company rule and the owner's own rule taken together; the owner's control beside it is named "Your rule for <tool>" or "Your rule for <tool> <operation>" and stays editable in every direction. A row no company rule covers keeps its control's name "<tool>" or "<tool> <operation>" and shows no lock. An Agent no company rule covers shows nothing extra.
import type {
  CompanyRulesForAgent,
  ConnectionView,
  GrantToolAccess,
} from "api-server-api";
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

const world = vi.hoisted(() => ({
  rules: undefined as CompanyRulesForAgent | undefined,
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: ReactNode }) => children,
  HintTooltip: ({
    children,
    content,
    label,
    ...rest
  }: {
    children: ReactNode;
    content: ReactNode;
    label: string;
  }) =>
    createElement(
      "span",
      null,
      createElement(
        "button",
        { type: "button", "aria-label": label, ...rest },
        children,
      ),
      content,
    ),
}));
vi.mock("../../auth.js", () => ({
  getUser: () => ({ profile: { sub: "owner-sub" } }),
}));
vi.mock("../../modules/company-policy/api/agent-rules.js", () => ({
  useCompanyRulesForAgent: () => ({ data: world.rules }),
}));
vi.mock("../../modules/connections/api/mutations.js", () => ({
  useSetGrantToolAccess: () => ({
    isPending: false,
    error: null,
    mutateAsync: async () => {},
  }),
  useRefreshConnectionTools: () => ({
    isPending: false,
    error: null,
    data: undefined,
    mutate: () => {},
  }),
  useResetToolAnswer: () => ({
    isPending: false,
    error: null,
    mutate: () => {},
  }),
}));

const { GrantToolAccessDialog } =
  await import("../../modules/connections/components/grant-tool-access-dialog.js");

const GITHUB = {
  id: "conn-github",
  name: "github",
  templateId: "custom-mcp",
  authKind: "header",
  status: "active",
  toolAccess: {
    modes: ["allow-all", "read-only", "needs-approval"],
    defaultMode: "allow-all",
    tools: [
      { name: "issue_read", readOnly: true },
      { name: "add_issue_comment", readOnly: false },
      { name: "issue_write", readOnly: false },
    ],
    listedAt: new Date().toISOString(),
    listError: null,
  },
} as unknown as ConnectionView;

const ACCESS: GrantToolAccess = {
  read: "allow",
  write: "allow",
  overrides: {},
  operations: { issue_write: { close: "allow" } },
};

const RULES: CompanyRulesForAgent = {
  version: 2,
  agentWide: [
    {
      text: "The QA sign-off agent is used by testers only.",
      roles: ["tester"],
    },
  ],
  tools: [
    {
      tool: "issue_write",
      operation: "close",
      text: "Only testers may close issues.",
      roles: ["tester"],
    },
    {
      tool: "add_issue_comment",
      operation: null,
      text: "Developers and testers may comment on issues.",
      roles: ["developer", "tester"],
    },
  ],
};

let host: HTMLDivElement;
let root: Root;

const byTestId = (id: string) =>
  document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

const radiogroupNamed = (name: string) =>
  document.querySelector<HTMLElement>(
    `[role="radiogroup"][aria-label="${name}"]`,
  );

const checkedOf = (testId: string) =>
  byTestId(testId)!.querySelector<HTMLElement>('[data-state="checked"]')!
    .dataset.testid;

function open() {
  act(() =>
    root.render(
      createElement(GrantToolAccessDialog, {
        agent: { id: "agent-qa", name: "qa-signoff" },
        connection: GITHUB,
        access: ACCESS,
        onClose: () => {},
      }),
    ),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  world.rules = undefined;
});

const RULE_ONLY: CompanyRulesForAgent = { ...RULES, agentWide: [] };

const tooltipOf = (id: string) => byTestId(`${id}-tooltip`)!.textContent;

describe("company rules in the Tool access dialog", () => {
  // TEST_SCENARIO: the close operation, reserved for testers, which the owner allows: the row shows a lock named "Set by the company security policy" and no text of its own; its tooltip quotes the rule and says a tester is allowed. The owner's control is named "Your rule for issue_write close"; the owner goes Ask always, Ask once, Block and back to Allow, each step taken, and the tooltip follows.
  it("shows a company rule of an operation as a lock beside the owner's rule", () => {
    world.rules = RULE_ONLY;
    open();
    const base = "tool-operation-issue_write-close";
    const lock = byTestId(`${base}-company`)!;
    expect(lock.tagName).toBe("BUTTON");
    expect(lock.getAttribute("aria-label")).toBe(
      "Set by the company security policy",
    );
    expect(lock.querySelector("svg")).not.toBeNull();
    expect(
      radiogroupNamed("Your rule for issue_write close")!.dataset.testid,
    ).toBe(`${base}-rule`);
    expect(radiogroupNamed("issue_write close")).toBeNull();
    expect(
      byTestId(base)!
        .textContent!.replace(tooltipOf(`${base}-company`)!, "")
        .includes("Only testers"),
    ).toBe(false);
    expect(document.body.textContent).not.toContain("Your rule");
    expect(document.body.textContent).not.toContain("can't be changed here");
    expect(tooltipOf(`${base}-company`)).toBe(
      "Company policy · only testers · “Only testers may close issues.”In effect: a tester, allowed",
    );
    for (const [rule, want] of [
      ["ask", "In effect: a tester, and you're asked every time"],
      ["ask_once", "In effect: a tester, and you're asked the first time"],
      ["block", "In effect: blocked"],
      ["allow", "In effect: a tester, allowed"],
    ] as const) {
      act(() => byTestId(`${base}-rule-${rule}`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(
        rule === "allow" ? `${base}-rule-default` : `${base}-rule-${rule}`,
      );
      expect(tooltipOf(`${base}-company`)).toContain(want);
    }
  });

  // TEST_SCENARIO: a whole tool for developers or testers: its row shows the lock, the control is "Your rule for add_issue_comment", and the tooltip says a developer or tester is allowed. Its own operations are covered too.
  it("shows a company rule of a tool as a lock", () => {
    world.rules = RULE_ONLY;
    open();
    expect(
      radiogroupNamed("Your rule for add_issue_comment")!.dataset.testid,
    ).toBe("tool-rule-add_issue_comment-rule");
    expect(tooltipOf("tool-rule-add_issue_comment-company")).toBe(
      "Company policy · only developers or testers · “Developers and testers may comment on issues.”In effect: a developer or tester, allowed",
    );
  });

  // TEST_SCENARIO: rows no company rule covers keep their name and show no lock: another operation of the same tool, the tool itself, and a read tool.
  it("leaves rows no company rule covers as they were", () => {
    world.rules = RULE_ONLY;
    open();
    act(() => byTestId("tool-group-read-toggle")!.click());
    for (const [base, name] of [
      ["tool-operation-issue_write-label", "issue_write label"],
      ["tool-rule-issue_write", "issue_write"],
      ["tool-rule-issue_read", "issue_read"],
    ] as const) {
      expect(radiogroupNamed(name)!.dataset.testid).toBe(`${base}-rule`);
      expect(byTestId(`${base}-company`)).toBeNull();
      act(() => byTestId(`${base}-rule-block`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-block`);
    }
  });

  // TEST_SCENARIO: a rule of the whole Agent shows once at the top, with its sentence, and every row shows the lock, its tooltip quoting the rule, while each row's control stays editable.
  it("shows an Agent-wide rule at the top and a lock on every row", () => {
    world.rules = { ...RULES, tools: [] };
    open();
    act(() => byTestId("tool-group-read-toggle")!.click());
    const top = byTestId("grant-tool-access-company")!;
    expect(top.textContent).toContain(
      "Company policy · only testers · “The QA sign-off agent is used by testers only.” · can't be changed here",
    );
    expect(top.querySelector("button, input, select")).toBeNull();
    for (const [base, name] of [
      ["tool-rule-issue_read", "issue_read"],
      ["tool-rule-add_issue_comment", "add_issue_comment"],
      ["tool-operation-issue_write-label", "issue_write label"],
    ] as const) {
      expect(radiogroupNamed(`Your rule for ${name}`)!.dataset.testid).toBe(
        `${base}-rule`,
      );
      expect(tooltipOf(`${base}-company`)).toContain(
        "Company policy · only testers · “The QA sign-off agent is used by testers only.”",
      );
      act(() => byTestId(`${base}-rule-ask_once`)!.click());
      expect(checkedOf(`${base}-rule`)).toBe(`${base}-rule-ask_once`);
    }
  });

  // TEST_SCENARIO: no company rule covers the Agent, or the rules have not loaded: the dialog shows nothing extra.
  it("shows nothing extra without covering rules", () => {
    for (const rules of [
      undefined,
      { version: 2, agentWide: [], tools: [] },
    ] satisfies (CompanyRulesForAgent | undefined)[]) {
      world.rules = rules;
      open();
      expect(byTestId("grant-tool-access-company")).toBeNull();
      expect(document.body.textContent).not.toContain("Company policy");
      expect(
        document.querySelector(
          '[aria-label="Set by the company security policy"]',
        ),
      ).toBeNull();
    }
  });

  // TEST_SCENARIO: one sentence of the policy split into a rule of the close operation and a rule of the whole Agent, both for testers. The close row's tooltip quotes the sentence once and says "a tester", once; the block at the top quotes it once.
  it("shows a sentence split into two rules once", () => {
    const text =
      "Only testers close an issue, and the QA sign-off agent is used by testers only.";
    world.rules = {
      version: 3,
      agentWide: [
        { text, roles: ["tester"] },
        { text, roles: ["tester", "tester"] },
      ],
      tools: [
        { tool: "issue_write", operation: "close", text, roles: ["tester"] },
      ],
    };
    open();
    const tooltip = byTestId(
      "tool-operation-issue_write-close-company-tooltip",
    )!;
    expect([...tooltip.children].map((line) => line.textContent)).toEqual([
      `Company policy · only testers · “${text}”`,
      "In effect: a tester, allowed",
    ]);
    const top = byTestId("grant-tool-access-company-rules")!;
    expect(top.querySelectorAll("li")).toHaveLength(1);
  });

  // TEST_SCENARIO: two sentences with different roles cover add_issue_comment: both show, and "In effect" names both role sets, each once.
  it("keeps rules with different sentences and roles apart", () => {
    world.rules = {
      version: 3,
      agentWide: [],
      tools: [
        {
          tool: "add_issue_comment",
          operation: null,
          text: "Developers and testers may comment on issues.",
          roles: ["developer", "tester", "developer"],
        },
        {
          tool: "add_issue_comment",
          operation: null,
          text: "Only testers may comment on release issues.",
          roles: ["tester"],
        },
      ],
    };
    open();
    const tooltip = byTestId("tool-rule-add_issue_comment-company-tooltip")!;
    expect([...tooltip.children].map((line) => line.textContent)).toEqual([
      "Company policy · only developers or testers · “Developers and testers may comment on issues.”",
      "Company policy · only testers · “Only testers may comment on release issues.”",
      "In effect: a developer or tester and a tester, allowed",
    ]);
  });
});
