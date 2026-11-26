// TEST_OVERVIEW: the agent's MCP policy enforcement card names the install's policy service the way the chart names it (Helm controller.mcpPolicy.name and description), on its title and on its switch, so an owner sees the product they turn on; an install that names nothing shows the generic title and description.
import { AGENT_PERMISSIONS } from "api-server-api";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { AgentView } from "../../types.js";

vi.stubGlobal("window", new EventTarget());

const world = vi.hoisted(() => ({
  mcpPolicy: undefined as undefined | { name: string; description?: string },
}));

vi.mock("../../store.js", () => ({
  useStore: (select: (s: Record<string, unknown>) => unknown) =>
    select({ showConfirm: vi.fn() }),
}));
vi.mock("../../modules/features/api/queries.js", () => ({
  useFeatures: () => ({ data: { "mcp-policy-enforcement": true } }),
  useInstallCapabilities: () => ({
    data:
      world.mcpPolicy === undefined
        ? undefined
        : { features: {}, telemetryBackend: false, mcpPolicy: world.mcpPolicy },
  }),
}));
vi.mock("../../modules/mcp-policy/api/mutations.js", () => ({
  useSetMcpPolicyEnforcement: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { McpPolicyEnforcementCard } =
  await import("../../modules/mcp-policy/components/mcp-policy-enforcement-card.js");

function render(mcpPolicy: typeof world.mcpPolicy): string {
  world.mcpPolicy = mcpPolicy;
  const agent = {
    id: "agent-1",
    mcpPolicyEnforcement: false,
    access: { role: "owner", editors: [], permissions: [...AGENT_PERMISSIONS] },
  } as unknown as AgentView;
  return renderToStaticMarkup(
    createElement(McpPolicyEnforcementCard, { agent }),
  );
}

describe("the MCP policy enforcement card", () => {
  // TEST_SCENARIO: the chart names the policy service and says what it does; the card's title, its description and its switch's label all use those words, and the generic description is gone.
  it("names the install's policy service", () => {
    const html = render({
      name: "Sentry",
      description:
        "Decides every MCP tool call from the agent's description and the company security policy.",
    });
    expect(html).toContain(">Sentry<");
    expect(html).toContain(
      "Decides every MCP tool call from the agent&#x27;s description and the company security policy.",
    );
    expect(html).toContain('aria-label="Sentry"');
    expect(html).not.toContain("policy service, which allows or denies it");
  });

  // TEST_SCENARIO: an install that names nothing, or whose capabilities have not loaded yet, shows the generic title and description.
  it("falls back to the generic title and description", () => {
    for (const html of [
      render(undefined),
      render({ name: "MCP policy enforcement" }),
    ]) {
      expect(html).toContain(">MCP policy enforcement<");
      expect(html).toContain("policy service, which allows or denies it");
    }
  });
});
