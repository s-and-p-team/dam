// TEST_OVERVIEW: who may read and save an Agent's policy through the app's API. Saving needs the Agent's `policy` permission, which only its owner holds: the owner saves a new version, each in the security log, and an Agent Editor, who may view the Agent, reads the policy and its rules but is refused the save before the service runs. Someone the Agent is not shared with finds no Agent.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentPermission, ApiContext } from "api-server-api";
import { appRouter } from "api-server-api/router";
import { markTermsProven } from "api-server-api/trpc";
import * as securityLogModule from "../../core/security-log.js";
import { permissionsOf } from "../../modules/agents/domain/agent-permissions.js";
import { createAgentPolicyForUser } from "../../modules/agent-policy/services/agent-policy-service.js";
import { memoryAgentPolicyRepository } from "../helpers/agent-policy.js";

const OWNER: ApiContext["user"] = {
  sub: "owner-1",
  preferredUsername: "owner",
  email: "owner@platform.local",
  scopes: ["agents:manage"],
  agentIds: "*",
};
const EDITOR: ApiContext["user"] = {
  sub: "editor-1",
  preferredUsername: "editor",
  email: "editor@platform.local",
  scopes: ["agents:manage"],
  agentIds: "*",
};

function setup() {
  const repo = memoryAgentPolicyRepository();
  const contextOf = (
    user: ApiContext["user"],
    role: "owner" | "editor" | null,
  ): ApiContext => {
    const ctx = {
      user,
      agents: { isOwned: async () => role !== null },
      agentPolicy: createAgentPolicyForUser({
        repo,
        forConnection: async () => ({
          version: null,
          agentWide: [],
          tools: [],
        }),
      })({
        sub: user.sub,
        email: user.email ?? null,
      }),
      actOnAgent: async (_target: unknown, permission: AgentPermission) =>
        role === "editor" && !permissionsOf("editor").includes(permission)
          ? { ok: false as const }
          : { ok: true as const, ctx },
    } as unknown as ApiContext;
    markTermsProven(ctx);
    return ctx;
  };
  return {
    repo,
    owner: appRouter.createCaller(contextOf(OWNER, "owner")),
    editor: appRouter.createCaller(contextOf(EDITOR, "editor")),
    stranger: appRouter.createCaller(contextOf(EDITOR, null)),
  };
}

describe("an Agent's policy in the app's API", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // TEST_SCENARIO: the owner saves twice: each save is a new version, read back with who saved it, and each is in the security log with the Agent, the version and the text's length, never the text.
  it("lets the owner save new versions, each logged", async () => {
    const log = vi.spyOn(securityLogModule, "securityLog");
    const w = setup();
    const first = await w.owner.agentPolicy.save({
      agentId: "agent-q",
      text: "  Only testers close an issue.  ",
    });
    expect(first).toMatchObject({
      agentId: "agent-q",
      text: "Only testers close an issue.",
      version: 1,
      updatedByEmail: "owner@platform.local",
      rulesVersion: null,
      rules: [],
    });
    const second = await w.owner.agentPolicy.save({
      agentId: "agent-q",
      text: "Only testers use this agent.",
    });
    expect(second.version).toBe(2);
    const saves = log.mock.calls.filter(
      ([, event]) => event === "agent_policy.saved",
    );
    expect(saves.map(([, , fields]) => fields)).toEqual([
      expect.objectContaining({
        actor: "owner-1",
        agentId: "agent-q",
        detail: { version: 1, chars: 28 },
      }),
      expect.objectContaining({
        actor: "owner-1",
        agentId: "agent-q",
        detail: { version: 2, chars: 28 },
      }),
    ]);
    expect(JSON.stringify(saves)).not.toContain("testers");
  });

  // TEST_SCENARIO: an editor reads the owner's policy, and is refused its save as forbidden; the policy stays at the owner's version.
  it("lets an editor read it and not change it", async () => {
    const w = setup();
    await w.owner.agentPolicy.save({ agentId: "agent-q", text: "v1" });
    expect(
      await w.editor.agentPolicy.get({ agentId: "agent-q" }),
    ).toMatchObject({ text: "v1", version: 1 });
    await expect(
      w.editor.agentPolicy.save({ agentId: "agent-q", text: "mine" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await w.repo.read("agent-q")).text).toBe("v1");
  });

  // TEST_SCENARIO: someone the Agent is not shared with finds no Agent, for the read and the save.
  it("finds no Agent for a stranger", async () => {
    const w = setup();
    await expect(
      w.stranger.agentPolicy.get({ agentId: "agent-q" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      w.stranger.agentPolicy.save({ agentId: "agent-q", text: "x" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
