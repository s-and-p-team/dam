import { createHash, timingSafeEqual } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import type { ActingFor } from "../../../modules/mcp-policy/index.js";

const digest = (value: string) => createHash("sha256").update(value).digest();

function serviceTokenOnly(token: string): MiddlewareHandler {
  const expected = digest(token);
  return async (c, next) => {
    const presented = /^Bearer (.+)$/.exec(
      c.req.header("Authorization") ?? "",
    )?.[1];
    if (
      presented === undefined ||
      !timingSafeEqual(digest(presented), expected)
    )
      return c.json({ error: "unauthorized" }, 401);
    c.header("Cache-Control", "no-store");
    await next();
  };
}

/**
 * UNIT_BOUNDARY_DESCRIPTION: the in-cluster API the install's MCP policy service reads (Helm controller.mcpPolicy), mounted at `/internal/mcp-policy` only when the chart gives the api-server the service's token. `GET /agents/:id/acting-for` answers whom the Agent acts for right now: the people of its open turns, as the ACP relay recorded them. The public ingress sends only `/api` to the api-server, and every request must carry the token as a bearer, so nothing else learns who is using which Agent.
 */
export function createMcpPolicyRoutes(deps: {
  token: string;
  actingFor: ActingFor;
}) {
  const routes = new Hono();
  routes.use("*", serviceTokenOnly(deps.token));
  routes.get("/agents/:id/acting-for", (c) =>
    c.json({ people: deps.actingFor.of(c.req.param("id")) }),
  );
  return routes;
}
