// TEST_OVERVIEW: the experimental MCP policy enforcement as an Agent setting. It is off on a new agent, the owner turns it on and off in the agent's network settings, and it reaches the controller on the Agent's spec, which renders the gateway's policy filter from it. Unlike web search control it adds nothing to the agent's machine, so turning it pushes no runtime state.
import { describe, expect, it } from "vitest";
import { stubAgentsService } from "../helpers/agents-service-stub.js";

const create = { name: "test-agent", image: "example.com/agent:latest" };

describe("an agent's MCP policy enforcement", () => {
  // TEST_SCENARIO: a new agent has the check off, with no field on its spec, so its gateway renders no policy filter.
  it("is off on a new agent", async () => {
    const { agents, persist } = stubAgentsService();
    await agents.create(create);
    expect(persist.mock.calls[0]![0]).not.toHaveProperty("mcpPolicyEnforcement");
  });

  // TEST_SCENARIO: the settings switch sets the field to turn the check on and removes it to turn it off, so an agent switched off looks like one that never had it.
  it.each([
    [true, true],
    [false, null],
  ])("is set from settings: %s patches %s", async (value, patched) => {
    const { agents, patchSpec } = stubAgentsService();
    await agents.update({ id: "agent-1", mcpPolicyEnforcement: value });
    expect(patchSpec.mock.calls[0]![2]).toEqual({ mcpPolicyEnforcement: patched });
  });

  // TEST_SCENARIO: the check lives in the gateway alone, so turning it pushes no runtime state to the agent's machine.
  it.each([true, false])(
    "pushes no runtime state when the check turns %s",
    async (value) => {
      const { agents, pushRuntimeState } = stubAgentsService();
      await agents.update({ id: "agent-1", mcpPolicyEnforcement: value });
      expect(pushRuntimeState).not.toHaveBeenCalled();
    },
  );

  // TEST_SCENARIO: the checks an owner turns off are stored sorted and once each, and turning every one back on removes the field, so an agent with all checks on looks like one that never changed them.
  it.each([
    [["dg", "aiac", "dg"], ["aiac", "dg"]],
    [[], null],
  ])("turns checks %j off as %j", async (value, patched) => {
    const { agents, patchSpec } = stubAgentsService();
    await agents.update({ id: "agent-1", mcpPolicyDisabledChecks: value });
    expect(patchSpec.mock.calls[0]![2]).toEqual({ mcpPolicyDisabledChecks: patched });
  });
});
