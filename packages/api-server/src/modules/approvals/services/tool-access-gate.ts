import { securityLog } from "../../../core/security-log.js";
import { readGatewayBody, type GatewayBody } from "../domain/check-body.js";
import {
  readMcpRequestBody,
  type JsonRpcId,
} from "../domain/mcp-tool-calls.js";
import {
  batchedToolCalls,
  bodyNotCheckedRefusal,
  channelLimitRefusal,
  dataRefusedToolCall,
  dataUncheckedToolCalls,
  methodRefusal,
  refusedToolCalls,
  undecidedToolCalls,
  unheldConnectionRefusal,
  unnamedToolCall,
  unreadableRequestRefusal,
  type ToolAccessRefusal,
} from "../domain/tool-access-refusal.js";
import type { AgentIdentityResolver } from "./ext-authz-gate.js";

export interface ToolAccessConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly templateId: string;
}

// UNIT_BOUNDARY_DESCRIPTION: what limits the tool calls of one request. The fields name the Connection a refusal names when it is about no single tool. `channelLimited` says a channel limit limits the request, which also refuses its resources and prompts requests. `subject` answers one of the Connections whose grants decide the request's tool calls, by id, or null when that Connection is not one of them. `operationsOfCall` reads the operations of one call from its arguments as those Connections read them, each with its Template's own operations over the shipped ones. `channelLimitOf` answers the channel-limited grant that refuses one call under its limit, or null when none does. `writeAsks` says a call of the tool asks on a Restricted Agent even where its rule allows it, since it is not a read tool of every grant that decides it. `addressed` is the Connection the request addressed, when the Agent holds it: an allowed or asked call is attributed to it, since the gateway adds its credential.
export interface ToolAccessRules extends ToolAccessConnection {
  readonly channelLimited: boolean;
  readonly addressed: ToolAccessConnection | null;
  subject(connectionId: string): ToolAccessConnection | null;
  operationsOfCall(tool: string, args: unknown): readonly string[];
  channelLimitOf(tool: string, args: unknown): ToolAccessConnection | null;
  writeAsks(tool: string): boolean;
}

/* UNIT_BOUNDARY_DESCRIPTION: one person an Agent acts for, as the policy reads them: their Keycloak username and the realm roles of their sign-in. */
export interface ToolAccessPerson {
  readonly username: string;
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the question the tool-access policy answers for one tool call: the Agent, whether it is Restricted (whose gateway reads the MCP servers without a Secret too), the Connection the gateway says the request names or null, the host the limit was found on, the tool, the operations the call does as the Connections that decide it read them from its arguments (`ToolAccessRules.operationsOfCall`; none for a tool that does one thing), and the people the Agent acts for, or null when nobody is behind the call (a scheduled run, a channel turn without a signed-in Sender). */
export interface ToolAccessQuery {
  readonly agent: string;
  readonly restricted?: boolean;
  readonly connection: string | null;
  readonly host: string;
  readonly tool: string;
  readonly operations: readonly string[];
  readonly people: readonly ToolAccessPerson[] | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: whom an Agent acts for in the Session that made a call, from the ACP relay's record of open turns in this process: the Senders the relay itself stamped, never one a client claims. `sessionToken` is the Session token the call carried, or null for none, which acts for nobody, as does a token that does not verify, one of another Agent, or one whose reference the Agent's runtime does not know. */
export interface ToolAccessPeople {
  of(
    agentId: string,
    sessionToken: string | null,
  ): Promise<readonly ToolAccessPerson[]>;
}

/* UNIT_BOUNDARY_DESCRIPTION: a remembered answer of an Ask once rule, which a decision followed. */
export interface RememberedToolAnswer {
  readonly verdict: "allow" | "deny";
  readonly answeredBy: string;
  readonly answeredAt: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: where the rule that decided a tool call came from: the Agent's description, with its words, or a person's setting (also one copied from the release before), with who set it. */
export interface ToolRuleSource {
  readonly origin: "description" | "user" | "migrated";
  readonly reason: string | null;
  readonly by: string | null;
}

/* UNIT_BOUNDARY_DESCRIPTION: a restrict of the company security policy, or of the Agent's own policy, that refused a call: its sentence, the person the Agent acts for who does not meet it, or null when nobody is behind the call, and the roles any one of which they would need. */
export interface CompanyRuleRefusal {
  readonly text: string;
  readonly person: string | null;
  readonly roles: readonly string[];
}

/* UNIT_BOUNDARY_DESCRIPTION: the policy's answer to one tool call. Decided: the verdict, its reason, the Connections whose rules gave it (the deciding one first), the operation of the call that decided it, when a rule of one operation did, the Ask once rules without an answer that it read (by id), whose answer is remembered when the call asks, the remembered answer the deciding rule followed, if any, where the deciding rule of a grant came from, and the data version it was made from. Undecided: the policy could not be reached, answered something that is not a decision, or decided from data older than the last change, so the call is refused. */
export type ToolAccessDecision =
  | {
      readonly kind: "decided";
      readonly verdict: "allow" | "ask" | "deny";
      readonly reason: string;
      readonly connections: readonly string[];
      readonly operation?: string;
      readonly remember: readonly string[];
      readonly answer?: RememberedToolAnswer;
      readonly setFrom?: ToolRuleSource;
      readonly company?: CompanyRuleRefusal;
      readonly agentPolicy?: CompanyRuleRefusal;
      readonly version: number;
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: the tool-access policy, in the OPA sidecar, which decides each tool call from the tool rules. */
export interface ToolAccessDecisions {
  decide(query: ToolAccessQuery): Promise<ToolAccessDecision>;
}

/* UNIT_BOUNDARY_DESCRIPTION: the question Sentry's data check answers for one tool call the policy allowed or asks about: the Agent, by id and name, the Connection whose grant decided the call, the host, the tool and its operations, the people the Agent acts for (null for nobody), and the call's arguments as the body the gateway sent carries them. */
export interface DataCheckQuery {
  readonly agent: { readonly id: string; readonly name: string };
  readonly connection: { readonly id: string; readonly name: string };
  readonly host: string;
  readonly tool: string;
  readonly operations: readonly string[];
  readonly people: readonly ToolAccessPerson[] | null;
  readonly arguments: unknown;
}

/* UNIT_BOUNDARY_DESCRIPTION: the data check's answer for one tool call. Allow: no data rule of the company security policy refuses the data. Deny: the call carries data a data rule refuses; `policy` are the policy's own sentences that refuse it and `carries` says, in plain words, what data the call carries. Undecided: no verdict could be had (the check unreachable, no answer in time, or an answer that is not a verdict), so the call is refused. */
export type DataCheckVerdict =
  | { readonly kind: "allow" }
  | {
      readonly kind: "deny";
      readonly policy: readonly string[];
      readonly carries: string;
    }
  | { readonly kind: "undecided"; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: Sentry's data check, which an Agent with Sentry on asks after the policy allowed a tool call or before it asks for an approval. `sentryAgent` answers the Agent's name when it has Sentry on, or null when it has not, which skips the check. The data rules themselves are Sentry's and never reach the platform; the gate acts only on the verdict. */
export interface DataCheck {
  sentryAgent(agentId: string): Promise<{ readonly name: string } | null>;
  check(query: DataCheckQuery): Promise<DataCheckVerdict>;
}

// UNIT_BOUNDARY_DESCRIPTION: the tool-access limits of one Agent, read from the database once for each request, so a change of the owner's rules holds from the next request and one check never reads twice.
export interface ToolAccessConnections {
  forAgent(agentId: string): Promise<ToolAccessLimits>;
}

// UNIT_BOUNDARY_DESCRIPTION: the Agent's grants as one read saw them. `limiting` answers what limits the tool calls of a request to a host, where `connectionId` is the Connection the gateway says the request names, or null; null as the answer means nothing limits the request. `held` answers a Connection whose grant has a rule other than allow, on any host, or null when the Agent holds none. `granted` answers whether the Agent holds a grant of one Connection, by id. `restricted` says the Agent is Restricted.
export interface ToolAccessLimits {
  readonly restricted?: boolean;
  limiting(request: {
    host: string;
    connectionId: string | null;
  }): ToolAccessRules | null;
  held(): ToolAccessConnection | null;
  granted(connectionId: string): boolean;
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
  body: GatewayBody | undefined;
  /* UNIT_BOUNDARY_DESCRIPTION: the Session token the request carried in the header every Connection's MCP entry of the runtime writes, or null when it carried none. The gateway removes the header before the request goes upstream. */
  sessionToken?: string | null;
}

// UNIT_BOUNDARY_DESCRIPTION: one `tools/call` of a tool whose rule for this Agent is ask, which the gate holds as a tool-call approval. `connection` is the Connection whose grant gave the rule. `host` is the host the refusals name, `id` the call's JSON-RPC id, and `arguments` the call's arguments as sent. `askOnceRules` are the Ask once rules that asked, by id, whose answer the approval's answer is remembered as; empty when only Ask always rules asked. `operation` is the operation of the call whose rule asked, when a rule of one operation did.
export interface HeldToolCall {
  readonly connection: ToolAccessConnection;
  readonly host: string;
  readonly tool: string;
  readonly arguments: unknown;
  readonly id: JsonRpcId | undefined;
  readonly askOnceRules: readonly string[];
  readonly operation?: string;
}

export type ToolAccessGateOutcome =
  | { readonly kind: "pass"; readonly connectionIds: readonly string[] }
  | { readonly kind: "refuse"; readonly response: ToolAccessRefusal }
  | { readonly kind: "hold"; readonly toolCall: HeldToolCall };

export interface ToolAccessGate {
  check(input: ToolAccessGateInput): Promise<ToolAccessGateOutcome>;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: whether a request an approval released may still go: every Connection it names is still one the Agent holds a grant of, and, when the caller passes the request's own input, the whole check still passes. A channel limit, a tool rule, a company rule or a data rule that changed while the call waited is then refused, and the refusal of that check is the one the caller reads. A check that now holds the request passes only when the caller says the request's tool call was approved, since no second approval may be filed for a released request.
   */
  stillHeld(input: {
    agentId: string;
    connectionIds: readonly string[];
    input?: ToolAccessGateInput;
    toolCallApproved?: boolean;
  }): Promise<boolean>;
}

const PASS: ToolAccessGateOutcome = { kind: "pass", connectionIds: [] };

const RULE_OF_VERDICT = {
  allow: "allow",
  ask: "ask",
  deny: "block",
} as const;

function ruleOfDecision(
  limit: ToolAccessRules,
  decision: ToolAccessDecision,
): {
  readonly rule: "allow" | "ask" | "block" | "undecided";
  readonly connection: ToolAccessConnection;
  readonly reason: string;
  readonly remember: readonly string[];
  readonly answer?: RememberedToolAnswer;
  readonly operation?: string;
  readonly setFrom?: ToolRuleSource;
  readonly company?: CompanyRuleRefusal;
  readonly agentPolicy?: CompanyRuleRefusal;
} {
  if (decision.kind === "undecided")
    return {
      rule: "undecided",
      connection: limit,
      reason: decision.reason,
      remember: [],
    };
  const [deciding] = decision.connections;
  const connection = deciding === undefined ? null : limit.subject(deciding);
  if (!connection)
    return {
      rule: "undecided",
      connection: limit,
      reason:
        "the policy named no Connection whose grant limits this request in the database",
      remember: [],
    };
  return {
    rule: RULE_OF_VERDICT[decision.verdict],
    connection,
    reason: decision.reason,
    remember: decision.remember,
    ...(decision.answer ? { answer: decision.answer } : {}),
    ...(decision.operation !== undefined
      ? { operation: decision.operation }
      : {}),
    ...(decision.setFrom ? { setFrom: decision.setFrom } : {}),
    ...(decision.company ? { company: decision.company } : {}),
    ...(decision.agentPolicy ? { agentPolicy: decision.agentPolicy } : {}),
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
const MAX_LOGGED_TOOLS = 5;

// UNIT_BOUNDARY_DESCRIPTION: the JSON-RPC methods a channel-limited grant sends, besides notifications. Every other method is refused under the limit, because its answer is not a read of one of the picked channels.
const CHANNEL_LIMIT_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "tools/list",
  "tools/call",
]);

// UNIT_BOUNDARY_DESCRIPTION: the tool access step of the ext_authz gate, which holds an Agent to the tool access of its grant of an MCP Connection. The tool-access policy in the OPA sidecar decides each tool: allow passes, ask holds the call as a tool-call approval, and deny refuses it at once as a blocked tool. On a Restricted Agent a call of a tool that is not a read tool asks even where the policy allows it, so no write goes without its owner's approval. A grant its owner limited to some Slack channels limits more, before the policy is asked: only a tool call whose channel argument is one of those channel ids is put to the policy, every other tool call is refused under the channel limit, and so is any JSON-RPC method other than `initialize`, `ping`, `tools/list`, `tools/call` and a notification, while a client's own answer to the server passes. An Ask once rule with a remembered answer follows it: a remembered deny is refused with a text that says the call was denied before, by whom and when, and a call held for an Ask once rule names the rules its answer is remembered for. For an Agent with Sentry on, every call the policy allowed or asks about is then put to Sentry's data check, before any approval is asked for, so an approval never releases data the check refuses: a call that carries data a rule of the company security policy refuses is refused with the policy's sentence, and a call the check gives no verdict for is refused with a retry. A tool the policy cannot decide (the sidecar unreachable, an answer that is not a decision, a decision from data older than the last change, or one that names no Connection the database shows limiting the request) refuses the whole body with a retry, so the step fails closed. The database still says which grants limit a request; the policy says what each tool call gets. For a request that a grant limits, it reads the whole body the gateway sent. A body with a `tools/call` of a blocked tool is refused, also in a batch. A body of one `tools/call` of a tool that asks is answered with a hold, which the gate files as a tool-call approval; a batch that holds such a call is refused, since one approval answers one call. A call that names no tool is refused, since its rule cannot be told. A body whose tool calls are all allowed passes, also in a batch, and names the Connections whose grants gave those rules, so the gate checks them again before it releases the request. A refusal is an error the agent can read, and it answers every request of a batch, since no part of a refused body is sent. The limit is looked up for the TLS server name as well as for the Host header, so a forged Host does not skip it. A request that the gateway's address step names a Connection for, one this Agent holds no grant of, is refused rather than sent: the gateway may still carry that Connection's credential until it reloads, and spending it is what no grant rules. The grant is the Agent's own, which is the one its gateway mounts the credential from. A gateway that has not yet restarted onto the body check sends no server name, so the Host header alone could hide the Connection's MCP host: while the Agent holds a limiting grant, a TLS request that can carry a body and comes without a server name is refused with the restart's retry. A POST with no body in the check is refused too, even when its headers declare none, because an HTTP/2 request can carry a body without a length header; so is a body read in part or one that is not strict JSON, since a call could hide in it. Every other request passes on to the gate's other checks.
export function createToolAccessGate(deps: {
  connections: ToolAccessConnections;
  decisions: ToolAccessDecisions;
  people: ToolAccessPeople;
  dataCheck?: DataCheck;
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

  function limitOf(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
  ): { limit: ToolAccessRules; host: string } | null {
    const hosts = new Set(
      input.tlsHost === null ? [input.host] : [input.tlsHost, input.host],
    );
    for (const host of hosts) {
      const limit = limits.limiting({
        host,
        connectionId: input.connectionId,
      });
      if (limit) return { limit, host };
    }
    return null;
  }

  function gatewayNotRestarted(
    input: ToolAccessGateInput,
    limits: ToolAccessLimits,
  ): ToolAccessGateOutcome {
    if (
      input.tlsHost !== null ||
      !input.tls ||
      BODILESS_METHODS.has(input.method) ||
      NO_CHAIN_METHODS.has(input.method)
    )
      return PASS;
    const held = limits.held();
    if (!held) return PASS;
    return refuse(
      input,
      held,
      "tool-access-server-name-missing",
      bodyNotCheckedRefusal({ ...held, host: input.host }),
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

  /* UNIT_BOUNDARY_DESCRIPTION: the calls of one request the data check already allowed, by the request's own input. A request is checked again whole before it is released (`stillHeld`), and the data a call carries cannot change between the two checks, so an allow is not asked for twice; a deny or no verdict is never kept, and every other answer is asked again. */
  const dataAllowed = new WeakMap<ToolAccessGateInput, Set<string>>();

  async function dataVerdictsOf(
    input: ToolAccessGateInput,
    calls: readonly {
      readonly name: string;
      readonly operations: readonly string[];
      readonly arguments: unknown;
      readonly connection: ToolAccessConnection;
    }[],
    host: string,
    people: readonly ToolAccessPerson[] | null,
  ): Promise<
    | { readonly kind: "unchecked" }
    | {
        readonly kind: "checked";
        readonly verdicts: readonly {
          readonly call: (typeof calls)[number];
          readonly verdict: DataCheckVerdict;
        }[];
      }
  > {
    const check = deps.dataCheck;
    if (!check) return { kind: "unchecked" };
    let agent: { readonly name: string } | null;
    try {
      agent = await check.sentryAgent(input.agentId);
    } catch (error) {
      const reason = `the Agent's Sentry switch could not be read: ${error instanceof Error ? error.message : String(error)}`;
      return {
        kind: "checked",
        verdicts: calls.map((call) => ({
          call,
          verdict: { kind: "undecided", reason },
        })),
      };
    }
    if (!agent) return { kind: "unchecked" };
    const named = agent;
    const allowed = dataAllowed.get(input) ?? new Set<string>();
    dataAllowed.set(input, allowed);
    const verdicts = await Promise.all(
      calls.map(async (call) => {
        const key = JSON.stringify([
          named.name,
          call.connection.connectionId,
          call.name,
          call.operations,
          call.arguments,
          people,
          host,
        ]);
        if (allowed.has(key))
          return { call, verdict: { kind: "allow" as const } };
        try {
          const verdict = await check.check({
            agent: { id: input.agentId, name: named.name },
            connection: {
              id: call.connection.connectionId,
              name: call.connection.connectionName,
            },
            host,
            tool: call.name,
            operations: call.operations,
            people,
            arguments: call.arguments,
          });
          if (verdict.kind === "allow") allowed.add(key);
          return { call, verdict };
        } catch (error) {
          return {
            call,
            verdict: {
              kind: "undecided" as const,
              reason: error instanceof Error ? error.message : String(error),
            },
          };
        }
      }),
    );
    return { kind: "checked", verdicts };
  }

  async function check(
    input: ToolAccessGateInput,
  ): Promise<ToolAccessGateOutcome> {
    const limits = await limitsOf(input);
    if (!limits)
      return refuse(
        input,
        { connectionId: input.connectionId! },
        "tool-access-connection-unheld",
        unheldConnectionRefusal({ host: input.host }),
      );
    const found = limitOf(input, limits);
    if (!found) return gatewayNotRestarted(input, limits);
    const { limit } = found;
    const shown = { ...limit, host: found.host };

    if (BODILESS_METHODS.has(input.method)) return PASS;
    if (input.method !== "POST")
      return refuse(
        input,
        limit,
        "tool-access-method",
        methodRefusal(shown, input.method),
      );

    const body = readGatewayBody(input.body);
    if (body.kind === "absent" || body.kind === "unsent") {
      return body.kind === "unsent" && !body.declared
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
    const request =
      body.kind === "unreadable" ? body : readMcpRequestBody(body.text);
    if (request.kind === "unreadable")
      return refuse(
        input,
        limit,
        "tool-access-body-unreadable",
        unreadableRequestRefusal(shown),
      );

    const calls = request.messages.flatMap((message) =>
      message.toolCall ? [{ ...message.toolCall, id: message.id }] : [],
    );
    const ids = request.messages.flatMap((message) =>
      message.request && message.id !== undefined ? [message.id] : [],
    );
    const logged = {
      tools: calls.map((call) => call.name?.slice(0, MAX_LOGGED_NAME) ?? null),
    };

    if (limit.channelLimited) {
      const refusedMethods = request.messages.flatMap((message) =>
        message.method !== undefined &&
        !CHANNEL_LIMIT_METHODS.has(message.method) &&
        !message.method.startsWith("notifications/")
          ? [message.method]
          : [],
      );
      if (refusedMethods.length > 0)
        return refuse(
          input,
          limit,
          "tool-access-channel-limit",
          channelLimitRefusal(shown, {
            refused: refusedMethods,
            ids,
            batch: request.batch,
          }),
          { basis: "channel-limit", methods: refusedMethods },
        );
    }

    if (calls.length === 0) return PASS;

    const limited = calls.flatMap((call) => {
      if (call.name === null) return [];
      const connection = limit.channelLimitOf(call.name, call.arguments);
      return connection ? [{ name: call.name, connection }] : [];
    });
    const [firstLimited] = limited;
    if (firstLimited) {
      const refused = limited.map((call) => call.name);
      return refuse(
        input,
        firstLimited.connection,
        "tool-access-channel-limit",
        channelLimitRefusal(
          { ...firstLimited.connection, host: found.host },
          { refused, ids, batch: request.batch },
        ),
        {
          basis: "channel-limit",
          tools: refused
            .slice(0, MAX_LOGGED_TOOLS)
            .map((name) => name.slice(0, MAX_LOGGED_NAME)),
        },
      );
    }

    const named = calls.flatMap((call) => {
      if (call.name === null) return [];
      const operations = limit.operationsOfCall(call.name, call.arguments);
      return [
        {
          ...call,
          name: call.name,
          operations,
          asked: JSON.stringify([call.name, operations]),
        },
      ];
    });
    const questions = new Map(
      named.map((call) => [
        call.asked,
        { tool: call.name, operations: call.operations },
      ]),
    );
    const actingFor = (
      await deps.people.of(input.agentId, input.sessionToken ?? null)
    ).map(({ username, roles }) => ({ username, roles }));
    const people = actingFor.length === 0 ? null : actingFor;
    const decided = new Map(
      await Promise.all(
        [...questions].map(
          async ([asked, { tool, operations }]) =>
            [
              asked,
              ruleOfDecision(
                limit,
                await deps.decisions.decide({
                  agent: input.agentId,
                  restricted: limits.restricted === true,
                  connection: input.connectionId,
                  host: found.host,
                  tool,
                  operations,
                  people,
                }),
              ),
            ] as const,
        ),
      ),
    );
    const ruled = named.map((call) => {
      const decision = decided.get(call.asked)!;
      const writeAsks = decision.rule === "allow" && limit.writeAsks(call.name);
      const passes = decision.rule === "allow" || decision.rule === "ask";
      return {
        ...call,
        ...decision,
        ...(writeAsks ? { rule: "ask" as const, remember: [] } : {}),
        connection: passes
          ? (limit.addressed ?? decision.connection)
          : decision.connection,
      };
    });

    const [undecided] = ruled.filter((call) => call.rule === "undecided");
    if (undecided)
      return refuse(
        input,
        limit,
        "tool-access-undecided",
        undecidedToolCalls(shown, {
          ids,
          batch: request.batch,
          call: { tool: undecided.name, operations: undecided.operations },
        }),
        { ...logged, why: undecided.reason },
      );

    const blocked = ruled.filter((call) => call.rule === "block");
    const [firstBlocked] = blocked;
    if (firstBlocked) {
      const tools = blocked.map((call) => call.name);
      const refused = blocked.map((call) => ({
        tool: call.name,
        ...(call.operation !== undefined ? { operation: call.operation } : {}),
      }));
      return refuse(
        input,
        firstBlocked.connection,
        "tool-access-blocked",
        refusedToolCalls(
          { ...firstBlocked.connection, host: found.host },
          {
            refused,
            ids,
            batch: request.batch,
            ...(tools.length === 1 && firstBlocked.answer
              ? { deniedBefore: firstBlocked.answer }
              : {}),
            ...(firstBlocked.setFrom ? { setFrom: firstBlocked.setFrom } : {}),
            ...(firstBlocked.company ? { company: firstBlocked.company } : {}),
            ...(firstBlocked.agentPolicy
              ? { agentPolicy: firstBlocked.agentPolicy }
              : {}),
          },
        ),
        {
          tools: tools.map((name) => name.slice(0, MAX_LOGGED_NAME)),
          why: firstBlocked.reason,
          ...(firstBlocked.answer ? { remembered: true } : {}),
          ...(firstBlocked.company ? { source: "company" } : {}),
          ...(firstBlocked.agentPolicy ? { source: "agent-policy" } : {}),
        },
      );
    }

    if (ruled.length < calls.length)
      return refuse(
        input,
        limit,
        "tool-access-unnamed",
        unnamedToolCall(shown, { ids, batch: request.batch }),
        logged,
      );

    const data = await dataVerdictsOf(input, ruled, found.host, people);
    if (data.kind === "checked") {
      const denied = data.verdicts.find(
        ({ verdict }) => verdict.kind === "deny",
      );
      if (denied && denied.verdict.kind === "deny")
        return refuse(
          input,
          denied.call.connection,
          "tool-access-data-denied",
          dataRefusedToolCall(
            { ...denied.call.connection, host: found.host },
            {
              refused: {
                tool: denied.call.name,
                ...(denied.call.operations.length === 1
                  ? { operation: denied.call.operations[0]! }
                  : {}),
              },
              policy: denied.verdict.policy,
              carries: denied.verdict.carries,
              ids,
              batch: request.batch,
            },
          ),
          {
            ...logged,
            source: "company-data",
            why: denied.verdict.policy.join(" "),
          },
        );
      const unchecked = data.verdicts.find(
        ({ verdict }) => verdict.kind === "undecided",
      );
      if (unchecked && unchecked.verdict.kind === "undecided")
        return refuse(
          input,
          unchecked.call.connection,
          "tool-access-data-undecided",
          dataUncheckedToolCalls(
            { ...unchecked.call.connection, host: found.host },
            { ids, batch: request.batch },
          ),
          {
            ...logged,
            source: "company-data",
            why: unchecked.verdict.reason,
          },
        );
    }

    const asked = ruled.find((call) => call.rule === "ask");
    if (!asked)
      return {
        kind: "pass",
        connectionIds: [
          ...new Set(
            ruled
              .map((call) => call.connection.connectionId)
              .filter((id) => limits.granted(id)),
          ),
        ],
      };
    if (request.batch)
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
        askOnceRules: asked.remember,
        ...(asked.operation !== undefined
          ? { operation: asked.operation }
          : {}),
      },
    };
  }

  return {
    async stillHeld({
      agentId,
      connectionIds,
      input,
      toolCallApproved = false,
    }) {
      if (connectionIds.length > 0) {
        const limits = await deps.connections.forAgent(agentId);
        if (!connectionIds.every((id) => limits.granted(id))) return false;
      }
      if (input) {
        const outcome = await check(input);
        if (outcome.kind === "refuse") return false;
        if (outcome.kind === "hold" && !toolCallApproved) return false;
      }
      return true;
    },
    check,
  };
}
