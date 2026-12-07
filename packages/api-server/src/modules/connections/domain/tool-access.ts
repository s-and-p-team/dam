import {
  shippedToolOperationsWith,
  UNKNOWN_OPERATION,
  type Connection,
  type ConnectionTemplateToolAccess,
  type ConnectionTool,
  type GrantToolAccess,
  type ToolMode,
  type ToolOperations,
  type ToolRule,
} from "api-server-api";
import type { ConnectionTemplate } from "./connection-template.js";

export type ToolAccessTemplate = Pick<
  ConnectionTemplate,
  "toolAccess" | "defaultToolMode" | "toolOperations"
>;

/* UNIT_BOUNDARY_DESCRIPTION: one Connection granted to an Agent, with the tool access stored on that grant, or null when the grant stores none and follows its Connection's tool mode. */
export interface GrantedConnection {
  readonly connection: Connection;
  readonly toolAccess: GrantToolAccess | null;
}

export interface LimitingConnection {
  readonly connectionId: string;
  readonly connectionName: string;
  readonly templateId: string;
}

/* UNIT_BOUNDARY_DESCRIPTION: what limits the tool calls of one request. The fields name the Connection that a refusal names when it is about no single tool. `subject` answers one of the Connections whose grants decide the request's tool calls, by id, or null when that Connection is not one of them. `operationsOfCall` reads the operations of one call of the request as those Connections read them (see `toolAccessFor`). */
export interface ToolAccessLimit extends LimitingConnection {
  subject(connectionId: string): LimitingConnection | null;
  operationsOfCall(tool: string, args: unknown): readonly string[];
}

export interface McpServer {
  readonly url: string;
  readonly host: string;
  readonly injectHost: string;
  readonly headerName: string;
  readonly valueFormat: string;
}

export type McpToolListOutcome =
  | { readonly ok: true; readonly tools: readonly ConnectionTool[] }
  | { readonly ok: false; readonly reason: string };

/* UNIT_BOUNDARY_DESCRIPTION: reads the tools an MCP server lists, with the credential the caller passes as request headers. A failure is an outcome with a short reason the owner can read, not a throw. */
export interface McpToolLister {
  list(url: URL, headers: Record<string, string>): Promise<McpToolListOutcome>;
}

const ALL_TOOL_MODES: readonly ToolMode[] = [
  "allow-all",
  "read-only",
  "needs-approval",
];

/* UNIT_BOUNDARY_DESCRIPTION: the tool mode a Connection is in: the one it stores, else its Template's default, else allow all. */
export function toolModeOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): ToolMode {
  return (
    connection.toolAccess?.mode ?? template?.defaultToolMode ?? "allow-all"
  );
}

export function isMcpConnection(
  connection: Pick<Connection, "contributions">,
): boolean {
  return connection.contributions.some((c) => c.kind === "mcp-entry");
}

/* UNIT_BOUNDARY_DESCRIPTION: the MCP server of a Connection whose requests the gateway can read: the address of its MCP entry, and the entry that injects its credential on that address's host. Only a Connection with a Secret injects a credential, so the gateway terminates its TLS and can send each request's body to the check. Null for a Connection with no MCP entry, and for one with no auth, whose requests pass the gateway unread. */
export function mcpServerOf(
  connection: Pick<Connection, "auth" | "contributions">,
): McpServer | null {
  if (connection.auth.kind === "none") return null;
  for (const entry of connection.contributions) {
    if (entry.kind !== "mcp-entry") continue;
    let url: URL;
    try {
      url = new URL(entry.url);
    } catch {
      continue;
    }
    const inject = connection.contributions.find(
      (c) =>
        c.kind === "egress-inject" &&
        (c.host.toLowerCase() === url.host ||
          c.host.toLowerCase() === url.hostname),
    );
    if (inject?.kind !== "egress-inject") continue;
    return {
      url: entry.url,
      host: url.hostname,
      injectHost: inject.host,
      headerName: inject.headerName,
      valueFormat: inject.valueFormat,
    };
  }
  return null;
}

const OPERATIONS_OF_TEMPLATE = new WeakMap<object, ToolOperations>();

/* UNIT_BOUNDARY_DESCRIPTION: the operations of the tools of a Connection of this Template: the shipped ones with the Template's own over them, a tool the Template defines in place of the shipped one, or the shipped ones alone for a Template with none of its own, or no Template. Each Template's are read once. */
export function toolOperationsOf(
  template: Pick<ConnectionTemplate, "toolOperations"> | null | undefined,
): ToolOperations {
  const own = template?.toolOperations;
  if (own === undefined) return shippedToolOperationsWith();
  const read = OPERATIONS_OF_TEMPLATE.get(own);
  if (read) return read;
  const operations = shippedToolOperationsWith(own);
  OPERATIONS_OF_TEMPLATE.set(own, operations);
  return operations;
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool modes an MCP Connection offers its owner, and none for any other Connection. All three where the gateway reads the Connection's requests, which is every MCP Connection with a Secret; allow all alone on one with no auth. */
export function toolModesOf(
  connection: Pick<Connection, "auth" | "contributions">,
): readonly ToolMode[] {
  if (!isMcpConnection(connection)) return [];
  return mcpServerOf(connection) ? ALL_TOOL_MODES : ["allow-all"];
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool modes a Template offers at connect, for a Template that makes an MCP Connection, and none for any other. A custom MCP server's address comes with the create, so its Template is known as MCP by its category. One with no auth offers allow all alone; the modes the Connection really offers are decided again from the Connection the create builds. */
export function templateToolAccessOf(
  template: Pick<
    ConnectionTemplate,
    "category" | "contributions" | "authKind" | "defaultToolMode"
  >,
): ConnectionTemplateToolAccess | undefined {
  const makesMcp = template.category === "mcp" || isMcpConnection(template);
  if (!makesMcp) return undefined;
  return {
    defaultMode: template.defaultToolMode ?? "allow-all",
    modes: template.authKind === "none" ? ["allow-all"] : ALL_TOOL_MODES,
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tools as a Connection stores them, each with the description its server gives. Where the Template declares its own read list, as the Slack Account does, that list decides which tools read, whatever hints the server sets. */
export function storedToolsOf(
  listed: readonly ConnectionTool[],
  template: ToolAccessTemplate | null | undefined,
): ConnectionTool[] {
  const readTools = template?.toolAccess?.readTools;
  return listed.map((tool) => ({
    name: tool.name,
    readOnly: readTools ? readTools.includes(tool.name) : tool.readOnly,
    ...(tool.description !== undefined
      ? { description: tool.description }
      : {}),
  }));
}

/* UNIT_BOUNDARY_DESCRIPTION: the tools a Connection in read only may call, and a Connection in needs approval calls without asking: the Template's own read list where it declares one, else the stored tools the server marks as reading. A tool neither names is not a read tool. */
export function readToolsOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): readonly string[] {
  if (template?.toolAccess) return template.toolAccess.readTools;
  return (connection.toolAccess?.tools ?? []).flatMap((tool) =>
    tool.readOnly ? [tool.name] : [],
  );
}

const STRICTNESS: Readonly<Record<ToolRule, number>> = {
  allow: 0,
  ask: 1,
  ask_once: 1,
  block: 2,
};

function stricterRule(a: ToolRule, b: ToolRule): ToolRule {
  return STRICTNESS[a] >= STRICTNESS[b] ? a : b;
}

const ACCESS_OF_MODE: Readonly<Record<ToolMode, GrantToolAccess>> = {
  "read-only": { read: "allow", write: "block", overrides: {} },
  "needs-approval": { read: "allow", write: "ask", overrides: {} },
  "allow-all": { read: "allow", write: "allow", overrides: {} },
};

/* UNIT_BOUNDARY_DESCRIPTION: the tool access that a tool mode stands for, with no overrides. A grant that stores no access of its own gets the access of its Connection's mode, so it behaves as the mode did before access moved to the grant. */
export function accessOfMode(mode: ToolMode): GrantToolAccess {
  return ACCESS_OF_MODE[mode];
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access a new grant starts with, for a Connection whose requests the gateway reads. Each group takes the stricter rule of two: the safe start (read only where the Template's default mode is read only, as on the Slack Account, else reads allowed and every other tool asking) and the access of the Connection's tool mode. So a new grant never starts looser than the mode the owner chose. */
export function startingAccessOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): GrantToolAccess {
  const safe = accessOfMode(
    template?.defaultToolMode === "read-only" ? "read-only" : "needs-approval",
  );
  const chosen = accessOfMode(toolModeOf(connection, template));
  return {
    read: stricterRule(safe.read, chosen.read),
    write: stricterRule(safe.write, chosen.write),
    overrides: {},
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the group rules a write from an Agent's description sets on its grant of a Connection, and the ones it may replace. The read tools are allowed, as every tool mode allows them; every other tool asks once, or is blocked where the Connection's own tool mode blocks it, so the description never makes a group looser than the Connection: a read-only Connection still blocks a tool that does not read and the description does not name. `starting` is the grant's starting access, which a person's group rule still equal to it is taken to be. */
export function descriptionGroupsOf(
  connection: Connection,
  template: ToolAccessTemplate | null | undefined,
): {
  groups: { read: ToolRule; write: ToolRule };
  starting: { read: ToolRule; write: ToolRule };
} {
  const mode = accessOfMode(toolModeOf(connection, template));
  const starting = startingAccessOf(connection, template);
  return {
    groups: {
      read: "allow",
      write: mode.write === "block" ? "block" : "ask_once",
    },
    starting: { read: starting.read, write: starting.write },
  };
}

export const MAX_TOOL_ACCESS_OVERRIDES = 500;
export const MAX_TOOL_NAME_LENGTH = 256;

/* UNIT_BOUNDARY_DESCRIPTION: the rule of each operation a tool access names, as tool, operation and rule. */
export function operationRulesOf(
  access: GrantToolAccess,
): { tool: string; operation: string; rule: ToolRule }[] {
  return Object.entries(access.operations ?? {}).flatMap(([tool, rules]) =>
    Object.entries(rules).map(([operation, rule]) => ({
      tool,
      operation,
      rule,
    })),
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: a tool access as it is stored: an override equal to the rule of its tool's group says nothing, so it is dropped, and so is a rule of an operation equal to its tool's rule. The group of a tool is the read tools for a read tool, else every other tool. A tool access with no rule of any operation stores none. */
export function normalizedAccess(
  access: GrantToolAccess,
  readTools: readonly string[],
): GrantToolAccess {
  const overrides = Object.fromEntries(
    Object.entries(access.overrides).filter(
      ([tool, rule]) =>
        rule !== (readTools.includes(tool) ? access.read : access.write),
    ),
  );
  const groups = { read: access.read, write: access.write, overrides };
  const operations = new Map<string, [string, ToolRule][]>();
  for (const { tool, operation, rule } of operationRulesOf(access)) {
    if (rule === ruleOfTool(groups, readTools, tool)) continue;
    const list = operations.get(tool) ?? [];
    list.push([operation, rule]);
    operations.set(tool, list);
  }
  if (operations.size === 0) return groups;
  return {
    ...groups,
    operations: Object.fromEntries(
      [...operations].map(([tool, list]) => [tool, Object.fromEntries(list)]),
    ),
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool access of one grant: the one it stores, else the access of its Connection's tool mode. */
export function grantAccessOf(
  grant: GrantedConnection,
  template: ToolAccessTemplate | null | undefined,
): GrantToolAccess {
  return (
    grant.toolAccess ?? accessOfMode(toolModeOf(grant.connection, template))
  );
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule of one tool in a tool access: its override, else the rule of the read tools for a read tool, else the rule of every other tool. A tool the stored list does not name is not a read tool. */
export function ruleOfTool(
  access: GrantToolAccess,
  readTools: readonly string[],
  tool: string,
): ToolRule {
  if (Object.hasOwn(access.overrides, tool)) return access.overrides[tool]!;
  return readTools.includes(tool) ? access.read : access.write;
}

/* UNIT_BOUNDARY_DESCRIPTION: the rule of one tool call in a tool access, for the operations the call does (`operationsOfCall`). An operation with a rule of its own takes it; any other operation follows its tool's rule. The unknown operation takes the stricter of its tool's rule and the rule of every other tool, as a tool the server adds later does, so a shape nothing knows is never looser than either. A call that does several operations takes the strictest of their rules, so each must be allowed. A call of no operation is decided as the whole tool, at least as strict as every rule of its operations, with a tool that has rules per operation and none of its own starting from the stricter of the two group rules; the policy decides the same way. */
export function ruleOfCall(
  access: GrantToolAccess,
  readTools: readonly string[],
  tool: string,
  operations: readonly string[],
): ToolRule {
  const toolRule = ruleOfTool(access, readTools, tool);
  const own =
    access.operations && Object.hasOwn(access.operations, tool)
      ? access.operations[tool]!
      : {};
  if (operations.length === 0) {
    const ruled = Object.values(own);
    const base =
      Object.hasOwn(access.overrides, tool) || ruled.length === 0
        ? toolRule
        : stricterRule(access.read, access.write);
    return ruled.reduce(stricterRule, base);
  }
  return operations
    .map((operation) => {
      if (operation === UNKNOWN_OPERATION)
        return stricterRule(toolRule, access.write);
      return Object.hasOwn(own, operation) ? own[operation]! : toolRule;
    })
    .reduce(stricterRule);
}

function rulesOf(access: GrantToolAccess): ToolRule[] {
  return [
    access.read,
    access.write,
    ...Object.values(access.overrides),
    ...operationRulesOf(access).map(({ rule }) => rule),
  ];
}

/* UNIT_BOUNDARY_DESCRIPTION: whether a tool access limits any tool call, that is whether any of its rules, an operation's included, is other than allow. */
export function limitsToolCalls(access: GrantToolAccess): boolean {
  return rulesOf(access).some((rule) => rule !== "allow");
}

function blocksAny(access: GrantToolAccess): boolean {
  return rulesOf(access).some((rule) => rule === "block");
}

interface GrantOnHost {
  readonly connection: LimitingConnection;
  readonly access: GrantToolAccess;
  readonly operations: ToolOperations;
}

function limitingConnectionOf(connection: Connection): LimitingConnection {
  return {
    connectionId: connection.id,
    connectionName: connection.name,
    templateId: connection.templateId,
  };
}

function grantsOnHost(
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  host: string,
): (GrantOnHost & { readonly id: string })[] {
  return granted.flatMap((grant) => {
    if (mcpServerOf(grant.connection)?.host !== host) return [];
    const template = templateOf(grant.connection.templateId);
    return [
      {
        id: grant.connection.id,
        connection: limitingConnectionOf(grant.connection),
        access: grantAccessOf(grant, template),
        operations: toolOperationsOf(template),
      },
    ];
  });
}

/* UNIT_BOUNDARY_DESCRIPTION: the tool-access limit that applies to one request an Agent sends to a host, or null when nothing limits it. Only a granted Connection whose MCP server is on that host can limit a request, and only when its grant has a rule other than allow, or for an Agent with Sentry on (`everyGrant`), whose every call the company security policy's rules may decide. A request that names such a Connection is decided by that grant's rules alone. Any other request can still leave with a granted credential, because the gateway adds one where nothing contests the host, so it is decided by every grant of the Agent there; the tool-access policy gives each tool the strictest of their rules. The Connection a refusal names is the first limiting one with a block, else the first limiting one, since block refuses at once and never asks a person for an approval they did not expect. A call's operations are read by the Connections that decide it, each with its Template's own operations over the shipped ones: the named Connection's alone, else every operation any of them reads, since each operation is decided and the strictest wins. */
export function toolAccessFor(
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  request: { host: string; connectionId: string | null },
  opts: { everyGrant?: boolean } = {},
): ToolAccessLimit | null {
  const onHost = grantsOnHost(granted, templateOf, request.host);
  const named = onHost.find((grant) => grant.id === request.connectionId);
  const subjects = named ? [named] : onHost;
  const limiting = subjects.filter(
    (grant) => opts.everyGrant === true || limitsToolCalls(grant.access),
  );
  const shown =
    limiting.find((grant) => blocksAny(grant.access)) ?? limiting[0];
  if (!shown) return null;
  const operations = subjects.map((grant) => grant.operations);
  return {
    ...shown.connection,
    subject(connectionId) {
      return (
        subjects.find((grant) => grant.id === connectionId)?.connection ?? null
      );
    },
    operationsOfCall(tool, args) {
      return [
        ...new Set(
          operations.flatMap((ops) => ops.operationsOfCall(tool, args)),
        ),
      ];
    },
  };
}

/* UNIT_BOUNDARY_DESCRIPTION: a granted Connection whose grant has a rule other than allow (any grant, with `everyGrant`), on any host, or null when every grant the gateway reads allows every tool. A grant with a block comes first. It is for a request whose real host the gateway did not say. */
export function heldToolAccess(
  granted: readonly GrantedConnection[],
  templateOf: (templateId: string) => ToolAccessTemplate | null | undefined,
  opts: { everyGrant?: boolean } = {},
): LimitingConnection | null {
  const limiting = granted.flatMap((grant) => {
    if (!mcpServerOf(grant.connection)) return [];
    const access = grantAccessOf(
      grant,
      templateOf(grant.connection.templateId),
    );
    return opts.everyGrant === true || limitsToolCalls(access)
      ? [{ connection: limitingConnectionOf(grant.connection), access }]
      : [];
  });
  const shown =
    limiting.find((grant) => blocksAny(grant.access)) ?? limiting[0];
  return shown?.connection ?? null;
}
