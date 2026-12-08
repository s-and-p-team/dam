import { securityLog } from "../../../core/security-log.js";
import { decodedUtf8 } from "../domain/check-body.js";
import {
  readMcpRequestBody,
  type JsonRpcId,
} from "../domain/mcp-tool-calls.js";
import {
  batchedToolCalls,
  bodyNotCheckedRefusal,
  methodRefusal,
  refusedToolCalls,
  undecidedRequestRefusal,
  undecidedToolCalls,
  unheldConnectionRefusal,
  unnamedToolCall,
  unreadableRequestRefusal,
  type ToolAccessRefusal,
} from "../domain/tool-access-refusal.js";
import type { AgentIdentityResolver } from "./ext-authz-gate.js";
import type { ModelCallBody } from "./web-search-gate.js";

export interface ToolAccessConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly templateId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: the question the tool-access policy answers: the Agent, the Connection the gateway says the request names or null, the host, the tool, and the Agent's tool rules as the request's one read of the database saw them, in the shape the policy reads. A null tool asks about a call whose tool cannot be told, which gets the strictest rule any tool could get; a null host asks about a request whose host cannot be told, which every Connection the Agent holds decides. Operations and people are later parts of the input, sent empty. */
export interface ToolAccessQuery {
  readonly agent: string;
  readonly connection: string | null;
  readonly host: string | null;
  readonly tool: string | null;
  readonly operations: readonly string[];
  readonly people: null;
  readonly rules: object;
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's answer to one tool call. Decided: the verdict, its reason, the Connections whose rules gave it (the deciding one first). Undecided: the policy could not be reached or answered something that is not a decision, so the call is refused. */
export type ToolAccessDecision =
  | {
      readonly kind: "decided";
      readonly verdict: "allow" | "ask" | "deny";
      readonly reason: string;
      readonly connections: readonly string[];
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: the tool-access policy, in the OPA sidecar, which decides each tool call from the tool rules sent with the question. */
export interface ToolAccessDecisions {
  decide(query: ToolAccessQuery): Promise<ToolAccessDecision>;
}

// UNIT_BOUNDARY_DESCRIPTION: the tool-access limits of one Agent, read from the database once for each request, so a change of the owner's rules holds from the next request and one check never reads twice.
export interface ToolAccessConnections {
  forAgent(agentId: string): Promise<ToolAccessLimits>;
}

// UNIT_BOUNDARY_DESCRIPTION: what one read of the database saw of an Agent, as facts. `reaching` answers the Connections the Agent holds whose MCP server is on a host, in the order of its grants, or on any host for null; none means no tool rule can limit a request there. `granted` answers whether the Agent holds a grant of one Connection, by id. `rules` are the tool rules of the same read, in the shape the tool-access policy reads, which the gate sends with each question. What a rule means is the policy's to tell.
export interface ToolAccessLimits {
  reaching(host: string | null): readonly ToolAccessConnection[];
  granted(connectionId: string): boolean;
  readonly rules: object;
}

type EgressIdentity = NonNullable<
  Awaited<ReturnType<AgentIdentityResolver["resolve"]>>
>;

export interface ToolAccessGateInput {
  agentId: string;
  identity: EgressIdentity;
  via: string | undefined;
  host: string;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the request came over TLS. A gateway that checks a body sends the server name with every TLS request of its chains, so a TLS request without one comes from a gateway that has not restarted yet. */
  tls: boolean;
  /* UNIT_BOUNDARY_DESCRIPTION: the server name of the TLS session the request came on, when the gateway sent it. The gateway picks the chain and its credential by that name, and the agent writes the Host header freely, so the limit is looked up for both names. */
  tlsHost: string | null;
  method: string;
  path: string;
  connectionId: string | null;
  body: ModelCallBody | undefined;
}

// UNIT_BOUNDARY_DESCRIPTION: one `tools/call` of a tool whose rule for this Agent is ask, which the gate holds as a tool-call approval. `connection` is the Connection whose grant gave the rule. `host` is the host the refusals name, `id` the call's JSON-RPC id, and `arguments` the call's arguments as sent.
export interface HeldToolCall {
  readonly connection: ToolAccessConnection;
  readonly host: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly id: JsonRpcId | undefined;
}

export type ToolAccessGateOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "refuse"; readonly response: ToolAccessRefusal }
  | { readonly kind: "hold"; readonly toolCall: HeldToolCall };

export interface ToolAccessGate {
  check(input: ToolAccessGateInput): Promise<ToolAccessGateOutcome>;
  /* UNIT_BOUNDARY_DESCRIPTION: whether the Connection a request names is still one the Agent holds a grant of, read again after an approval released the request it was filed for. */
  stillHeld(
    input: Pick<ToolAccessGateInput, "agentId" | "identity" | "connectionId">,
  ): Promise<boolean>;
}

const PASS: ToolAccessGateOutcome = { kind: "pass" };

const RULE_OF_VERDICT = {
  allow: "allow",
  ask: "ask",
  deny: "block",
} as const;

interface DecidedRule {
  readonly rule: "allow" | "ask" | "block" | "undecided";
  readonly connection: ToolAccessConnection;
  readonly reason: string;
}

function ruleOfDecision(
  reaching: readonly ToolAccessConnection[],
  fallback: ToolAccessConnection,
  decision: ToolAccessDecision,
): DecidedRule {
  if (decision.kind === "undecided")
    return { rule: "undecided", connection: fallback, reason: decision.reason };
  const [deciding] = decision.connections;
  const connection = reaching.find((c) => c.connectionId === deciding);
  if (!connection)
    return {
      rule: "undecided",
      connection: fallback,
      reason:
        "the policy named no Connection of the Agent that reaches this request in the database",
    };
  return {
    rule: RULE_OF_VERDICT[decision.verdict],
    connection,
    reason: decision.reason,
  };
}

const BODILESS_METHODS: ReadonlySet<string> = new Set([
  "GET",
  "HEAD",
  "OPTIONS",
  "DELETE",
]);

const NO_CHAIN_METHODS: ReadonlySet<string> = new Set(["CONNECT", "*"]);

const MAX_LOGGED_NAME = 100;

// UNIT_BOUNDARY_DESCRIPTION: the tool access step of the ext_authz gate, which holds an Agent to the tool access of its grant of an MCP Connection. The tool-access policy in the OPA sidecar decides each tool from the Agent's tool rules, which the gate sends with the question: allow passes, ask holds the call as a tool-call approval, and deny refuses it at once as a blocked tool. A tool the policy cannot decide (the sidecar unreachable, an answer that is not a decision, or one that names no Connection the database shows limiting the request) refuses the whole body with a retry, so the step fails closed. The database says which of the Agent's Connections reach a request's host; the policy says everything a rule means: whether anything limits the request, which it answers as the rule of a call whose tool cannot be told, and what each tool call gets. The gate reads no rule itself. A request with no tool call in a readable body passes without a question. For a request that a grant limits, it reads the whole body the gateway sent. A body with a `tools/call` of a blocked tool is refused, also in a batch. A body of one `tools/call` of a tool that asks is answered with a hold, which the gate files as a tool-call approval; a batch that holds such a call is refused, since one approval answers one call. A call that names no tool is refused, since its rule cannot be told. A body whose tool calls are all allowed passes, also in a batch. A refusal is an error the agent can read, and it answers every request of a batch, since no part of a refused body is sent. The limit is looked up for the TLS server name as well as for the Host header, so a forged Host does not skip it. A request that the gateway's address step names a Connection for, one this Agent holds no grant of, is refused rather than sent: the gateway may still carry that Connection's credential until it reloads, and spending it is what no grant rules. The grant is the Agent's own, which is the one its gateway mounts the credential from. A gateway that has not yet restarted onto the body check sends no server name, so the Host header alone could hide the Connection's MCP host: while the Agent holds a limiting grant, which the policy tells for a question with no host, a TLS request that can carry a body and comes without a server name is refused with the restart's retry. A POST with no body in the check is refused too, even when its headers declare none, because an HTTP/2 request can carry a body without a length header; so is a body read in part or one that is not strict JSON, since a call could hide in it. Every other request passes on to the gate's other checks.
export function createToolAccessGate(deps: {
  connections: ToolAccessConnections;
  decisions: ToolAccessDecisions;
}): ToolAccessGate {
  function refuse(
    input: ToolAccessGateInput,
    connection: Pick<ToolAccessConnection, "connectionId">,
    reason: string,
    response: ToolAccessRefusal,
    detail: Record<string, unknown> = {},
  ): ToolAccessGateOutcome {
    securityLog("warn", "egress.decision", {
      category: "egress",
      actor: input.identity.ownerSub,
      actorKind: "agent",
      surface: "ext-authz",
      agentId: input.identity.agentId,
      target: input.host,
      decision: "deny",
      reason,
      detail: {
        method: input.method,
        path: input.path.split("?")[0],
        basis: "tool-access",
        connectionId: connection.connectionId,
        status: response.status,
        via: input.via,
        ...detail,
      },
    });
    return { kind: "refuse", response };
  }

  /* UNIT_BOUNDARY_DESCRIPTION: asks the policy for the rule of one tool, or of a call whose tool cannot be told for null, in a request that the Agent's Connections on the host decide; a null host is decided by every Connection the Agent holds. The caller has seen that a Connection reaches the host. An undecided answer names the Connection the request names, else the first that reaches the host. */
  function asking(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
    request: { host: string | null; connectionId: string | null },
  ): (tool: string | null) => Promise<DecidedRule> {
    const reaching = limits.reaching(request.host);
    const fallback =
      reaching.find((c) => c.connectionId === request.connectionId) ??
      reaching[0]!;
    return async (tool) =>
      ruleOfDecision(
        reaching,
        fallback,
        await deps.decisions.decide({
          agent: input.agentId,
          connection: request.connectionId,
          host: request.host,
          tool,
          operations: [],
          people: null,
          rules: limits.rules,
        }),
      );
  }

  /* UNIT_BOUNDARY_DESCRIPTION: what limits the tool calls of a request, or null when nothing does. The first of the hosts given, each one that a Connection of the Agent reaches, where the policy gives a call whose tool cannot be told anything but allow, limits it: `limit` is that answer, with the Connection a refusal names when it is about no single tool, and `ruleOf` asks the rule of one tool there. */
  async function limitOf(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
    hosts: readonly string[],
  ): Promise<{
    limit: DecidedRule;
    host: string;
    ruleOf: (tool: string) => Promise<DecidedRule>;
  } | null> {
    for (const host of hosts) {
      const ruleOf = asking(input, limits, {
        host,
        connectionId: input.connectionId,
      });
      const limit = await ruleOf(null);
      if (limit.rule !== "allow") return { limit, host, ruleOf };
    }
    return null;
  }

  async function gatewayNotRestarted(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
  ): Promise<ToolAccessGateOutcome> {
    if (
      input.tlsHost !== null ||
      !input.tls ||
      NO_CHAIN_METHODS.has(input.method) ||
      limits.reaching(null).length === 0
    )
      return PASS;
    const held = await asking(input, limits, {
      host: null,
      connectionId: null,
    })(null);
    if (held.rule === "allow") return PASS;
    const shown = { ...held.connection, host: input.host };
    return held.rule === "undecided"
      ? refuse(
          input,
          held.connection,
          "tool-access-undecided",
          undecidedRequestRefusal(shown),
          { why: held.reason },
        )
      : refuse(
          input,
          held.connection,
          "tool-access-server-name-missing",
          bodyNotCheckedRefusal(shown),
        );
  }

  async function limitsOf(
    input: Pick<ToolAccessGateInput, "agentId" | "identity" | "connectionId">,
  ): Promise<ToolAccessLimits | null> {
    const caller = await deps.connections.forAgent(input.agentId);
    if (input.connectionId === null || caller.granted(input.connectionId))
      return caller;
    return null;
  }

  return {
    async stillHeld(input) {
      return (await limitsOf(input)) !== null;
    },
    async check(input) {
      const limits = await limitsOf(input);
      if (!limits)
        return refuse(
          input,
          { connectionId: input.connectionId! },
          "tool-access-connection-unheld",
          unheldConnectionRefusal({ host: input.host }),
        );
      if (BODILESS_METHODS.has(input.method)) return PASS;
      const hosts = [
        ...new Set(
          input.tlsHost === null ? [input.host] : [input.tlsHost, input.host],
        ),
      ].filter((host) => limits.reaching(host).length > 0);
      if (hosts.length === 0) return gatewayNotRestarted(input, limits);

      const body = input.body;
      const text =
        input.method === "POST" && body?.sent && !body.partial
          ? decodedUtf8(body.bytes)
          : null;
      const request =
        text === null
          ? { kind: "unreadable" as const }
          : readMcpRequestBody(text);
      const calls =
        request.kind === "unreadable"
          ? []
          : request.messages.flatMap((message) =>
              message.toolCall ? [{ ...message.toolCall, id: message.id }] : [],
            );
      if (
        request.kind !== "unreadable" &&
        calls.length === 0 &&
        input.tlsHost !== null
      )
        return PASS;

      const found = await limitOf(input, limits, hosts);
      if (!found) return gatewayNotRestarted(input, limits);
      const { ruleOf } = found;
      const limit = found.limit.connection;
      const shown = { ...limit, host: found.host };
      const ids =
        request.kind === "unreadable"
          ? []
          : request.messages.flatMap((message) =>
              message.request && message.id !== undefined ? [message.id] : [],
            );
      const batch = request.kind !== "unreadable" && request.batch;
      const logged = {
        tools: calls.map(
          (call) => call.name?.slice(0, MAX_LOGGED_NAME) ?? null,
        ),
      };

      if (found.limit.rule === "undecided")
        return refuse(
          input,
          limit,
          "tool-access-undecided",
          input.method !== "POST" || request.kind === "unreadable"
            ? undecidedRequestRefusal(shown)
            : undecidedToolCalls(shown, { ids, batch }),
          { ...logged, why: found.limit.reason },
        );
      if (input.method !== "POST")
        return refuse(
          input,
          limit,
          "tool-access-method",
          methodRefusal(shown, input.method),
        );
      if (!body || !body.sent) {
        return body && !body.declared
          ? refuse(
              input,
              limit,
              "tool-access-body-missing",
              unreadableRequestRefusal(shown),
            )
          : refuse(
              input,
              limit,
              "tool-access-body-not-sent",
              bodyNotCheckedRefusal(shown),
            );
      }
      if (request.kind === "unreadable")
        return refuse(
          input,
          limit,
          "tool-access-body-unreadable",
          unreadableRequestRefusal(shown),
        );
      if (calls.length === 0) return PASS;

      const named = calls.flatMap((call) =>
        call.name === null ? [] : [{ ...call, name: call.name }],
      );
      const decided = new Map(
        await Promise.all(
          [...new Set(named.map((call) => call.name))].map(
            async (tool) => [tool, await ruleOf(tool)] as const,
          ),
        ),
      );
      const ruled = named.map((call) => ({
        ...call,
        ...decided.get(call.name)!,
      }));

      const [undecided] = ruled.filter((call) => call.rule === "undecided");
      if (undecided)
        return refuse(
          input,
          limit,
          "tool-access-undecided",
          undecidedToolCalls(shown, { ids, batch }),
          { ...logged, why: undecided.reason },
        );

      const blocked = ruled.filter((call) => call.rule === "block");
      const [firstBlocked] = blocked;
      if (firstBlocked) {
        const tools = blocked.map((call) => call.name);
        return refuse(
          input,
          firstBlocked.connection,
          "tool-access-blocked",
          refusedToolCalls(
            { ...firstBlocked.connection, host: found.host },
            { refused: tools, ids, batch },
          ),
          {
            tools: tools.map((name) => name.slice(0, MAX_LOGGED_NAME)),
            why: firstBlocked.reason,
          },
        );
      }

      if (ruled.length < calls.length)
        return refuse(
          input,
          limit,
          "tool-access-unnamed",
          unnamedToolCall(shown, { ids, batch }),
          logged,
        );

      const asked = ruled.find((call) => call.rule === "ask");
      if (!asked) return PASS;
      if (batch)
        return refuse(
          input,
          asked.connection,
          "tool-access-ask-batch",
          batchedToolCalls({ ...asked.connection, host: found.host }, { ids }),
          logged,
        );
      return {
        kind: "hold",
        toolCall: {
          connection: asked.connection,
          host: found.host,
          tool: asked.name,
          arguments: asked.arguments,
          id: asked.id,
        },
      };
    },
  };
}
