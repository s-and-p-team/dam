// TEST_OVERVIEW: the ACP relay records whom each Agent acts for, for the install's MCP policy service: the person signed in on the socket while their prompt's turn is open, and anyone who steers that Session meanwhile. Only frames the relay itself stamps count, so a Sender the client claims never lands in the list, and a prompt the platform makes adds no one. The prompt's response, seen on the way back, closes the turn. The in-cluster API answers the list, and the company security policy, only to a request bearing the service token.
import { STEER_METHOD } from "api-server-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import type { AgentsRepository } from "../../modules/agents/infrastructure/agents-repository.js";
import type { ApprovalsRelayService } from "../../modules/approvals/compose.js";
import type { SessionPresence } from "../../apps/api-server/agent-proxies/session-presence.js";
import type { RelayActor } from "../../apps/api-server/agent-proxies/upgrade.js";
import { createActingFor } from "../../modules/mcp-policy/index.js";
import { createMcpPolicyRoutes } from "../../apps/api-server/routes/mcp-policy.js";

const runtime = vi.hoisted(() => ({ port: 0 }));

vi.mock("../../modules/agents/infrastructure/k8s.js", async (original) => ({
  ...(await original<object>()),
  agentServiceAddress: () => `127.0.0.1:${String(runtime.port)}`,
}));

const { createAcpRelay } =
  await import("../../apps/api-server/agent-proxies/acp-relay.js");

const repo = {
  resolveIdentity: async (agentId: string) => ({ owner: "alice-sub", agentId }),
  ensureReady: async () => {},
  peekCached: () => null,
  patchAnnotation: async () => {},
} as unknown as AgentsRepository;

const approvals = {
  subscribeFrameInjects: () => () => {},
  resolveAcpNativeFromInSession: async () => {},
} as unknown as ApprovalsRelayService;

const presence = { acquire: () => () => {} } as unknown as SessionPresence;

type Person = Pick<RelayActor, "sub" | "username" | "email" | "editor">;

const alice: Person = {
  sub: "alice-sub",
  username: "alice",
  email: "alice@platform.local",
  editor: null,
};
const bob: Person = {
  sub: "bob-sub",
  username: "bob",
  email: "Bob@Platform.local",
  editor: {
    email: "bob@platform.local",
    ownerSub: "alice-sub",
    permissions: ["sessions"],
  },
};

const closers: (() => void)[] = [];

afterEach(() => {
  for (const close of closers.splice(0)) close();
});

async function listen(server: Server): Promise<number> {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return (server.address() as { port: number }).port;
}

async function world() {
  const upstream = createServer();
  const received: Record<string, unknown>[] = [];
  const agentSockets: WebSocket[] = [];
  const upstreamWss = new WebSocketServer({ server: upstream });
  upstreamWss.on("connection", (ws) => {
    agentSockets.push(ws);
    ws.on("message", (data) => {
      received.push(JSON.parse(String(data)) as Record<string, unknown>);
    });
  });
  closers.push(() => upstreamWss.close());
  runtime.port = await listen(upstream);

  const actingFor = createActingFor({ ttlMs: 60_000 });
  const relay = createAcpRelay(
    "ns",
    repo,
    approvals,
    presence,
    async () => null,
    undefined,
    actingFor,
  );
  let nextPerson: Person = alice;
  const front = createServer();
  front.on("upgrade", (req, socket, head) => {
    relay.handleUpgrade(req, socket, head, "agent-1", {
      ...nextPerson,
      surface: "ui",
      attached: () => {},
      opened: () => {},
    });
  });
  const port = await listen(front);

  async function signIn(person: Person) {
    nextPerson = person;
    const before = agentSockets.length;
    const client = new WebSocket(`ws://127.0.0.1:${String(port)}/`);
    closers.push(() => client.terminate());
    await new Promise<void>((res, rej) => {
      client.once("open", res);
      client.once("error", rej);
    });
    await vi.waitFor(() => expect(agentSockets.length).toBe(before + 1));
    const agent = agentSockets[before]!;
    return {
      send: (frame: object) => client.send(JSON.stringify(frame)),
      answer: (frame: object) => agent.send(JSON.stringify(frame)),
    };
  }

  return {
    signIn,
    actingFor,
    received: async (count: number) => {
      await vi.waitFor(() => expect(received).toHaveLength(count));
      return received;
    },
    people: () =>
      actingFor
        .of("agent-1")
        .map((p) => p.username)
        .sort(),
  };
}

const prompt = (id: number, sessionId: string, extra: object = {}) => ({
  jsonrpc: "2.0",
  id,
  method: "session/prompt",
  params: {
    sessionId,
    prompt: [{ type: "text", text: "close #1" }],
    _meta: { platform: { promptId: `p${String(id)}`, ...extra } },
  },
});

describe("ACP relay: whom an Agent acts for", () => {
  // TEST_SCENARIO: Alice prompts the Agent; while her turn runs the Agent acts for her, named by her Keycloak username, and once the runtime answers the prompt it acts for no one.
  it("lists the person whose turn is open until the prompt is answered", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    a.send(prompt(3, "s1"));
    await w.received(1);
    expect(w.actingFor.of("agent-1")).toEqual([
      { sub: "alice-sub", username: "alice", email: "alice@platform.local" },
    ]);
    a.answer({ jsonrpc: "2.0", id: 3, result: { stopReason: "end_turn" } });
    await vi.waitFor(() => expect(w.people()).toEqual([]));
  });

  // TEST_SCENARIO: Bob's browser claims Alice sent his prompt; the list must name Bob, who is signed in, or he would get Alice's permissions.
  it("ignores a Sender the client claims", async () => {
    const w = await world();
    const b = await w.signIn(bob);
    b.send(
      prompt(4, "s1", {
        sender: { sub: "alice-sub", email: "alice@platform.local" },
      }),
    );
    await w.received(1);
    expect(w.people()).toEqual(["bob"]);
  });

  // TEST_SCENARIO: Alice's turn runs and Bob steers the same Session; the Agent now acts for both, so a call goes through only if both may make it.
  it("adds a person who steers an open turn", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    a.send(prompt(5, "s1"));
    const b = await w.signIn(bob);
    b.send({
      jsonrpc: "2.0",
      id: 6,
      method: STEER_METHOD,
      params: {
        sessionId: "s1",
        prompt: [{ type: "text", text: "and assign it to me" }],
      },
    });
    await w.received(2);
    expect(w.people()).toEqual(["alice", "bob"]);
    a.answer({ jsonrpc: "2.0", id: 5, result: { stopReason: "end_turn" } });
    await vi.waitFor(() => expect(w.people()).toEqual([]));
  });

  // TEST_SCENARIO: Alice and Bob each run a turn in their own Session of the same Agent; the Agent acts for both until each turn is answered, and an answer to one turn leaves the other.
  it("keeps concurrent turns apart", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    const b = await w.signIn(bob);
    a.send(prompt(7, "s1"));
    b.send(prompt(7, "s2"));
    await w.received(2);
    expect(w.people()).toEqual(["alice", "bob"]);
    b.answer({ jsonrpc: "2.0", id: 7, result: { stopReason: "end_turn" } });
    await vi.waitFor(() => expect(w.people()).toEqual(["alice"]));
  });

  // TEST_SCENARIO: the platform's own prompt (initiator system) is no person's request, so it adds no one.
  it("adds no one for a prompt the platform makes", async () => {
    const w = await world();
    const a = await w.signIn(alice);
    a.send(prompt(8, "s1", { initiator: "system" }));
    await w.received(1);
    expect(w.people()).toEqual([]);
  });
});

describe("acting-for: a turn whose end the relay never sees", () => {
  // TEST_SCENARIO: Alice's socket closes mid-turn, so the answer never passes the relay; her entry stays, restricting only, until the time limit drops it.
  it("expires after the time limit", () => {
    let at = 0;
    const actingFor = createActingFor({ ttlMs: 1000, now: () => at });
    actingFor.promptRelayed("agent-1", "1:3", "s1", {
      sub: "alice-sub",
      username: "alice",
    });
    at = 999;
    expect(actingFor.of("agent-1")).toHaveLength(1);
    at = 1000;
    expect(actingFor.of("agent-1")).toEqual([]);
  });
});

describe("the in-cluster MCP policy API", () => {
  const actingFor = createActingFor({ ttlMs: 60_000 });
  actingFor.promptRelayed("agent-1", "1:3", "s1", {
    sub: "bob-sub",
    username: "bob",
  });
  const policy = {
    text: "Only testers close an issue.",
    version: 3,
    updatedAt: "2026-11-26T10:00:00.000Z",
    updatedByEmail: "dev@platform.local",
  };
  const routes = createMcpPolicyRoutes({
    token: "t".repeat(32),
    actingFor,
    companyPolicy: async () => policy,
  });

  // TEST_SCENARIO: the policy service presents its token and reads whom the Agent acts for; the answer is never cached.
  it("answers the people to the service token", async () => {
    const res = await routes.request("/agents/agent-1/acting-for", {
      headers: { Authorization: `Bearer ${"t".repeat(32)}` },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({
      people: [{ sub: "bob-sub", username: "bob" }],
    });
  });

  // TEST_SCENARIO: the policy service reads the company security policy with its version, so it re-reads its rules only when an operator saved a new one.
  it("answers the company security policy to the service token", async () => {
    const res = await routes.request("/company-policy", {
      headers: { Authorization: `Bearer ${"t".repeat(32)}` },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(policy);
    const anonymous = await routes.request("/company-policy");
    expect(anonymous.status).toBe(401);
  });

  // TEST_SCENARIO: a request without the token, or with another one, learns nothing about who uses which Agent.
  it.each([[undefined], ["Bearer wrong"], [`Basic ${"t".repeat(32)}`]])(
    "refuses %s",
    async (authorization) => {
      const res = await routes.request("/agents/agent-1/acting-for", {
        headers:
          authorization === undefined ? {} : { Authorization: authorization },
      });
      expect(res.status).toBe(401);
    },
  );
});
