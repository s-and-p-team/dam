import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import type { GrantToolAccess, ToolAnswerRule, ToolRule } from "api-server-api";
import {
  grantAccessOf,
  mcpServerOf,
  readToolsOf,
  ruleOfTool,
  type GrantedConnection,
  type ToolAccessTemplate,
} from "../../modules/connections/domain/tool-access.js";
import {
  toolAccessDataOf,
  type ScopedToolRule,
  type ToolAccessData,
} from "../../modules/connections/domain/tool-access-data.js";
import {
  answerRuleOf,
  rowsOfAccess,
  rowsOfMode,
  type ToolRuleRow,
} from "../../modules/connections/infrastructure/tool-rule-rows.js";
import {
  createOpaClient,
  type OpaClient,
} from "../../modules/tool-policy/infrastructure/opa-client.js";
import {
  createOpaToolDecisions,
  TOOL_ACCESS_DATA_PATH,
} from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";
import type {
  ToolAccessDecisions,
  ToolAccessQuery,
} from "../../modules/approvals/services/tool-access-gate.js";

export const TOOL_ACCESS_POLICY = fileURLToPath(
  new URL("../../../../../helm/policy/tool_access.rego", import.meta.url),
);

export interface RunningOpa {
  readonly url: string;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        typeof address === "object" && address
          ? resolve(address.port)
          : reject(new Error("no port")),
      );
    });
  });
}

async function healthy(url: string, child: ChildProcess): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(`opa exited with ${child.exitCode}`);
    try {
      if ((await fetch(`${url}/health`)).ok) return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
  throw new Error("opa did not become healthy");
}

/* UNIT_BOUNDARY_DESCRIPTION: a real OPA server on a free loopback port, or the one given to start it again where it was, with the chart's tool-access policy loaded, as the api-server's sidecar runs it. The `opa` binary is the mise tool of the repo. */
export async function startOpa(
  opts: { port?: number } = {},
): Promise<RunningOpa> {
  const port = opts.port ?? (await freePort());
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(
    "opa",
    [
      "run",
      "--server",
      `--addr=127.0.0.1:${port}`,
      "--log-level=error",
      "--skip-version-check",
      TOOL_ACCESS_POLICY,
    ],
    { stdio: ["ignore", "ignore", "inherit"] },
  );
  await healthy(url, child);
  return {
    url,
    async stop() {
      if (child.exitCode !== null) return;
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a remembered answer of one Ask once rule of a grant, as the tests hold it. */
export interface TestToolAnswer {
  readonly rule: ToolAnswerRule;
  readonly verdict: "allow" | "deny";
  readonly answeredBy?: string;
  readonly answeredAt?: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: a grant as the tests hold it, with the remembered answers of its Ask once rules. */
export interface AnsweredGrant extends GrantedConnection {
  readonly answers?: readonly TestToolAnswer[];
}

const TEST_ANSWERED_AT = "2026-12-06T10:00:00.000Z";

function sameAnswerRule(a: ToolAnswerRule, b: ToolAnswerRule): boolean {
  return "tool" in a
    ? "tool" in b && a.tool === b.tool
    : "group" in b && a.group === b.group;
}

/* UNIT_BOUNDARY_DESCRIPTION: the id the test data gives the row of one rule of a grant, so a test can name the rules a decision remembers. */
export function testRuleIdOf(
  agentId: string,
  connectionId: string,
  rule: ToolAnswerRule,
): string {
  return `${agentId}|${connectionId}|${"tool" in rule ? `tool:${rule.tool}` : rule.group}`;
}

function rowIdOf(
  agentId: string | null,
  connectionId: string,
  row: ToolRuleRow,
): string {
  const rule = answerRuleOf(row);
  return agentId !== null && rule
    ? testRuleIdOf(agentId, connectionId, rule)
    : `${agentId ?? "mode"}|${connectionId}|${row.toolGroup ?? row.tool}`;
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's data for Agents' grants as the gate tests write them: each Connection's tool mode as its two mode rows, and each grant's tool access as its rows, the way the repository stores them, with the ids `testRuleIdOf` gives and each grant's remembered answers on their rows. */
export function toolAccessDataOfGrants(
  byAgent: Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): ToolAccessData {
  const connections = new Map(
    Object.values(byAgent)
      .flat()
      .map((grant) => [grant.connection.id, grant.connection] as const),
  );
  const scoped = (
    connectionId: string,
    agentId: string,
    access: GrantToolAccess | null,
    answers: readonly TestToolAnswer[],
  ): ScopedToolRule[] =>
    (access ? rowsOfAccess(access) : []).map((row) => {
      const rule = answerRuleOf(row);
      const answer = rule
        ? answers.find((a) => sameAnswerRule(a.rule, rule))
        : undefined;
      return {
        ...row,
        id: rowIdOf(agentId, connectionId, row),
        connectionId,
        agentId,
        answer: answer
          ? {
              verdict: answer.verdict,
              answeredBy: answer.answeredBy ?? "user-1",
              answeredAt: new Date(answer.answeredAt ?? TEST_ANSWERED_AT),
            }
          : null,
      };
    });
  const rules: ScopedToolRule[] = [
    ...[...connections.values()].flatMap((connection) => {
      const mode = connection.toolAccess?.mode;
      return mode
        ? rowsOfMode(mode).map((row) => ({
            ...row,
            id: rowIdOf(null, connection.id, row),
            connectionId: connection.id,
            agentId: null,
            answer: null,
          }))
        : [];
    }),
    ...Object.entries(byAgent).flatMap(([agentId, grants]) =>
      grants.flatMap((grant) =>
        scoped(
          grant.connection.id,
          agentId,
          grant.toolAccess,
          grant.answers ?? [],
        ),
      ),
    ),
  ];
  return toolAccessDataOf(
    {
      connections: [...connections.values()],
      grants: Object.entries(byAgent).flatMap(([agentId, grants]) =>
        grants.map((grant) => ({ agentId, connectionId: grant.connection.id })),
      ),
      rules,
    },
    templateOf,
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the gate's tool-access decisions from a real OPA, with every change pushed before the next decision: decisions run one at a time, and each first writes the data the test holds now under a new version, as the api-server's sync does on a change, then asks the policy through the same adapter the api-server uses. */
export function opaDecisionsOf(
  opa: RunningOpa,
  dataOf: () => ToolAccessData,
): ToolAccessDecisions {
  const client = createOpaClient({ url: opa.url });
  let version = 0;
  const decisions = createOpaToolDecisions({
    opa: client,
    requiredVersion: () => version,
    refill: () => {},
  });
  let tail: Promise<unknown> = Promise.resolve();
  return {
    decide(query) {
      const decided = tail.then(async () => {
        version += 1;
        await client.putData(TOOL_ACCESS_DATA_PATH, { ...dataOf(), version });
        return decisions.decide(query);
      });
      tail = decided.catch(() => {});
      return decided;
    },
  };
}

const VERDICT_OF_RULE = {
  allow: "allow",
  ask: "ask",
  ask_once: "ask",
  block: "deny",
} as const satisfies Record<ToolRule, "allow" | "ask" | "deny">;
const STRICTNESS = { allow: 0, ask: 1, deny: 2 } as const;

/* UNIT_BOUNDARY_DESCRIPTION: the decision the gate made in TypeScript before the policy moved to OPA, in the policy's answer shape: for each tool, the strictest rule among the grants that decide the request (the named grant on the host, else every grant there), with the first grant that gives it as the deciding rule. An Ask once rule of a grant follows its remembered answer, else asks and names its row to remember. A named Connection the Agent holds no grant of, or no grant on the host, is the policy's deny with no rule. The policy's own table tests and a comparison with a real OPA over every combination prove the two agree, so the gate tests can use it with no I/O. */
export function previousToolAccessDecision(
  byAgent: Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  input: ToolAccessQuery,
  version: number,
): {
  verdict: "allow" | "ask" | "deny";
  reason: string;
  rules: {
    connection: string;
    remember?: string[];
    answer?: {
      verdict: "allow" | "deny";
      answered_by: string;
      answered_at: string;
    };
  }[];
  version: number;
} {
  const held = byAgent[input.agent] ?? [];
  const onHost = held.filter(
    (grant) => mcpServerOf(grant.connection)?.host === input.host,
  );
  const named = onHost.find(
    (grant) => grant.connection.id === input.connection,
  );
  const subjects = named ? [named] : onHost;
  const stale =
    (input.connection !== null &&
      !held.some((grant) => grant.connection.id === input.connection)) ||
    subjects.length === 0;
  if (stale) return { verdict: "deny", reason: "stale", rules: [], version };
  const ruled = subjects.map((grant) => {
    const template = templateOf(grant.connection.templateId);
    const access = grantAccessOf(grant, template);
    const readTools = readToolsOf(grant.connection, template);
    const rule = ruleOfTool(access, readTools, input.tool);
    const connection = grant.connection.id;
    if (rule !== "ask_once" || !grant.toolAccess)
      return { connection, verdict: VERDICT_OF_RULE[rule] };
    const scope: ToolAnswerRule = Object.hasOwn(access.overrides, input.tool)
      ? { tool: input.tool }
      : { group: readTools.includes(input.tool) ? "read" : "write" };
    const answer = grant.answers?.find((a) => sameAnswerRule(a.rule, scope));
    if (!answer)
      return {
        connection,
        verdict: "ask" as const,
        remember: [testRuleIdOf(input.agent, connection, scope)],
      };
    return {
      connection,
      verdict: answer.verdict,
      answer: {
        verdict: answer.verdict,
        answered_by: answer.answeredBy ?? "user-1",
        answered_at: answer.answeredAt ?? TEST_ANSWERED_AT,
      },
    };
  });
  const top = Math.max(...ruled.map((r) => STRICTNESS[r.verdict]));
  const deciding = ruled.filter((r) => STRICTNESS[r.verdict] === top);
  return {
    verdict: deciding[0]!.verdict,
    reason: "previous",
    rules: deciding.map(({ verdict: _, ...r }) => r),
    version,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: an OPA client faked at its HTTP boundary: it answers the tool-access decision from the grants the test holds at that moment, with the gate's earlier TypeScript decision, and resolves without I/O, so tests that step the gate a microtask at a time keep their timing. */
export function fakeOpaClient(
  grantsOf: () => Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): OpaClient {
  return {
    async putData() {},
    async evaluate(_path, input) {
      return previousToolAccessDecision(
        grantsOf(),
        templateOf,
        input as ToolAccessQuery,
        0,
      );
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the gate's tool-access decisions through the api-server's own OPA adapter, over the fake client. */
export function fakeOpaDecisionsOf(
  grantsOf: () => Readonly<Record<string, readonly AnsweredGrant[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): ToolAccessDecisions {
  return createOpaToolDecisions({
    opa: fakeOpaClient(grantsOf, templateOf),
    requiredVersion: () => 0,
    refill: () => {},
  });
}
