// TEST_OVERVIEW: the Operator page's company security policy card shows only on an install whose MCP policy service reads the policy, names that service, shows the saved text, and says which version is in force and who saved it, so an operator never assumes a rule that is not there.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.stubGlobal("window", new EventTarget());

const world = vi.hoisted(() => ({
  reads: true,
  policy: {
    text: "Only testers close an issue.",
    version: 2,
    updatedAt: "2026-11-26T10:00:00.000Z",
    updatedByEmail: "dev@platform.local" as string | null,
  },
}));

vi.mock("../../modules/features/api/queries.js", () => ({
  useInstallCapabilities: () => ({
    data: {
      features: {},
      telemetryBackend: false,
      mcpPolicy: { name: "Sentry", readsCompanyPolicy: world.reads },
    },
  }),
}));
vi.mock("../../modules/company-policy/api/queries.js", () => ({
  useCompanyPolicy: () => ({ data: world.policy, isError: false }),
}));
vi.mock("../../modules/company-policy/api/mutations.js", () => ({
  useSaveCompanyPolicy: () => ({ mutate: vi.fn(), isPending: false }),
}));

const { CompanyPolicySection, savedLine } =
  await import("../../modules/company-policy/components/company-policy-section.js");

const render = () => renderToStaticMarkup(createElement(CompanyPolicySection));

describe("the company security policy card", () => {
  // TEST_SCENARIO: the install's policy service reads the policy; the card names the service and shows the saved text with its version and who saved it.
  it("shows the policy in force", () => {
    world.reads = true;
    const html = render();
    expect(html).toContain("Company security policy");
    expect(html).toContain("Enforced by Sentry");
    expect(html).toContain("Only testers close an issue.");
    expect(html).toMatch(/Version 2, saved .* by dev@platform\.local\./);
  });

  // TEST_SCENARIO: no policy service reads the policy on this install, so a card would promise rules nothing enforces; it is left out.
  it("is left out when nothing reads the policy", () => {
    world.reads = false;
    expect(render()).toBe("");
  });

  // TEST_SCENARIO: before the first save the policy is empty at version 0, so there is no saved line; a save with no email names only the version and time.
  it("says nothing was saved before the first save", () => {
    expect(
      savedLine({ version: 0, updatedAt: null, updatedByEmail: null }),
    ).toBeNull();
    expect(
      savedLine({
        version: 1,
        updatedAt: "2026-11-26T10:00:00.000Z",
        updatedByEmail: null,
      }),
    ).toMatch(/^Version 1, saved .*\.$/);
  });
});
