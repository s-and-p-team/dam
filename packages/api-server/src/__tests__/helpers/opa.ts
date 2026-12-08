import { spawn, type ChildProcess } from "node:child_process";
import { request } from "node:http";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import type { GrantToolAccess } from "api-server-api";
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
  rowsOfAccess,
  rowsOfMode,
} from "../../modules/connections/infrastructure/tool-rule-rows.js";
import {
  createOpaClient,
  type OpaClient,
} from "../../modules/tool-policy/infrastructure/opa-client.js";
import { createOpaToolDecisions } from "../../modules/tool-policy/infrastructure/opa-tool-decisions.js";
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

/* UNIT_BOUNDARY_DESCRIPTION: the tool rules the gate sends with a question, for Agents' grants as the gate tests write them: each Connection's tool mode as its two mode rows, and each grant's tool access as its rows, the way the repository stores them. */
export function toolAccessDataOfGrants(
  byAgent: Readonly<Record<string, readonly GrantedConnection[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
): ToolAccessData {
  const connections = new Map(
    Object.values(byAgent)
      .flat()
      .map((grant) => [grant.connection.id, grant.connection] as const),
  );
  const scoped = (
    connectionId: string,
    agentId: string | null,
    access: GrantToolAccess | null,
  ): ScopedToolRule[] =>
    (access ? rowsOfAccess(access) : []).map((row) => ({
      ...row,
      connectionId,
      agentId,
    }));
  const rules = [
    ...[...connections.values()].flatMap((connection) => {
      const mode = connection.toolAccess?.mode;
      return mode
        ? rowsOfMode(mode).map((row) => ({
            ...row,
            connectionId: connection.id,
            agentId: null,
          }))
        : [];
    }),
    ...Object.entries(byAgent).flatMap(([agentId, grants]) =>
      grants.flatMap((grant) =>
        scoped(grant.connection.id, agentId, grant.toolAccess),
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

/* UNIT_BOUNDARY_DESCRIPTION: the gate's tool-access decisions from a real OPA, through the same adapter the api-server uses. */
export function opaDecisionsOf(opa: RunningOpa): ToolAccessDecisions {
  return createOpaToolDecisions({ opa: createOpaClient({ url: opa.url }) });
}

/* UNIT_BOUNDARY_DESCRIPTION: an OPA client for tests that freeze the clock: the same call as the api-server's client, sent with node's HTTP on a new connection each time and with no timeout, so no timer stands between a question and its answer. */
export function steppedOpaClient(opa: RunningOpa): OpaClient {
  return {
    evaluate: (path, input) =>
      new Promise<unknown>((resolve, reject) => {
        const sent = request(
          new URL(`/v1/data/${path}`, opa.url),
          {
            method: "POST",
            agent: false,
            headers: { "content-type": "application/json" },
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("error", reject);
            response.on("end", () => {
              const status = response.statusCode ?? 0;
              if (status < 200 || status >= 300)
                return reject(
                  new Error(`OPA answered POST ${path} with ${status}`),
                );
              const answer: unknown = JSON.parse(
                Buffer.concat(chunks).toString("utf8"),
              );
              resolve(
                typeof answer === "object" && answer !== null
                  ? (answer as { result?: unknown }).result
                  : undefined,
              );
            });
          },
        );
        sent.on("error", reject);
        sent.end(JSON.stringify({ input }));
      }),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the gate's decisions from the chart's policy in a real OPA, for tests that step the gate under a frozen clock. `decisions` asks the policy through the api-server's own adapter; `settled` resolves when no question is open and the gate has run on, so a test can wait for the policy's answers where it once waited for microtasks alone. */
export function steppedOpaDecisions(opa: () => RunningOpa): {
  readonly decisions: ToolAccessDecisions;
  settled(): Promise<void>;
} {
  const open = new Set<Promise<unknown>>();
  let inner: ToolAccessDecisions | undefined;
  return {
    decisions: {
      decide(query) {
        inner ??= createOpaToolDecisions({ opa: steppedOpaClient(opa()) });
        const answer = inner.decide(query);
        open.add(answer);
        void answer.finally(() => open.delete(answer));
        return answer;
      },
    },
    async settled() {
      for (;;) {
        for (let i = 0; i < 50; i++) await Promise.resolve();
        if (open.size === 0) return;
        await Promise.allSettled([...open]);
      }
    },
  };
}

const VERDICT_OF_RULE = { allow: "allow", ask: "ask", block: "deny" } as const;
const STRICTNESS = { allow: 0, ask: 1, deny: 2 } as const;

/* UNIT_BOUNDARY_DESCRIPTION: the decision the gate made in TypeScript before the policy moved to OPA, in the policy's answer shape: for each tool, the strictest rule among the grants that decide the request (the named grant on the host, else every grant there), with the first grant that gives it as the deciding rule. A named Connection the Agent holds no grant of, or no grant on the host, is the policy's deny with no rule. The policy's own table tests and a comparison with a real OPA over every combination prove the two agree, so the gate tests can use it with no I/O. */
export function previousToolAccessDecision(
  byAgent: Readonly<Record<string, readonly GrantedConnection[]>>,
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  input: Omit<ToolAccessQuery, "rules"> & { tool: string },
): {
  verdict: "allow" | "ask" | "deny";
  reason: string;
  rules: { connection: string }[];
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
  if (stale) return { verdict: "deny", reason: "stale", rules: [] };
  const ruled = subjects.map((grant) => {
    const template = templateOf(grant.connection.templateId);
    const rule = ruleOfTool(
      grantAccessOf(grant, template),
      readToolsOf(grant.connection, template),
      input.tool,
    );
    return { connection: grant.connection.id, verdict: VERDICT_OF_RULE[rule] };
  });
  const top = Math.max(...ruled.map((r) => STRICTNESS[r.verdict]));
  const deciding = ruled.filter((r) => STRICTNESS[r.verdict] === top);
  return {
    verdict: deciding[0]!.verdict,
    reason: "previous",
    rules: deciding.map((r) => ({ connection: r.connection })),
  };
}
