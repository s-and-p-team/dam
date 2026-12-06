import type { GitHubAppEngine } from "../../modules/connections/infrastructure/github-app-engine.js";
import type { Connection, GrantScope, GrantToolAccess } from "api-server-api";

import type { ConnectionTemplateRegistry } from "../../modules/connections/domain/connection-template.js";
import { createConnectionsService } from "../../modules/connections/services/connections-service.js";
import {
  createContributionFanOut,
  type FanOutPort,
} from "../../modules/connections/services/contribution-fanout.js";
import type { RuntimeMutator } from "../../modules/runtime-delivery/index.js";
import type {
  ConnectionsRepository,
  GrantToolAnswerRow,
} from "../../modules/connections/infrastructure/connections-repository.js";
import {
  rewriteOfRows,
  rowsOfAccess,
  scopeOfAnswerRule,
} from "../../modules/connections/infrastructure/tool-rule-rows.js";
import type { SecretStore } from "../../modules/secret-store/index.js";
import type { XactLock } from "../../core/xact-lock.js";
import type { ProviderModelCatalog } from "../../modules/connections/services/provider-model-catalog.js";
import type { DamKeyPort } from "../../modules/connections/domain/dam-connection.js";
import type {
  McpToolLister,
  McpToolListOutcome,
} from "../../modules/connections/domain/tool-access.js";

/**
 * TEST_OVERVIEW: the in-memory Connections store and service wiring the
 * deployment-owned provider tests read, so the deployment CurveBender's
 * regressions run against one fake.
 */
export function unused<T extends object>(fields: Partial<T> = {}): T {
  return new Proxy(fields, {
    get(target, key) {
      if (key in target) return Reflect.get(target, key);
      throw new Error(`Unexpected dependency: ${String(key)}`);
    },
  }) as T;
}

export function keyedMutex(): XactLock {
  const tails = new Map<string, Promise<unknown>>();
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const run = (tails.get(key) ?? Promise.resolve()).then(fn);
    tails.set(
      key,
      run.catch(() => {}),
    );
    return run;
  };
}

/** UNIT_BOUNDARY_DESCRIPTION: the launching parent of every Agent in a suite with no child Agents: none, so each new grant takes the starting access. */
export const noConnectionsParent = async (): Promise<string | null> => null;

export interface FakeMcpToolLister extends McpToolLister {
  calls: { url: string; headers: Record<string, string> }[];
  answer: McpToolListOutcome;
}

export function fakeMcpToolLister(
  answer: McpToolListOutcome = { ok: true, tools: [] },
): FakeMcpToolLister {
  const lister: FakeMcpToolLister = {
    calls: [],
    answer,
    list: async (url, headers) => {
      lister.calls.push({ url: url.toString(), headers });
      return lister.answer;
    },
  };
  return lister;
}

export interface StoredSecret {
  fields: Record<string, string>;
  annotations: Record<string, string>;
  labels?: Record<string, string>;
  purpose: string;
}

export interface ConnectionsStore {
  rows: Map<string, Connection>;
  grants: Set<string>;
  grantAccess: Map<string, GrantToolAccess | null>;
  /* UNIT_BOUNDARY_DESCRIPTION: the remembered answers of each grant's Ask once rules, by `<connection>|<agent>`; an answer whose rule is written again goes, as the table's rows do. */
  grantAnswers: Map<string, GrantToolAnswerRow[]>;
  grantScopes: Map<string, { scope: GrantScope | null; derivedKey: string }>;
  secrets: Map<string, StoredSecret>;
}

export const newConnectionsStore = (): ConnectionsStore => ({
  rows: new Map(),
  grants: new Set(),
  grantAccess: new Map(),
  grantAnswers: new Map(),
  grantScopes: new Map(),
  secrets: new Map(),
});

export interface SecretReads {
  get: number;
  getField: number;
}

export function memorySecretStore(
  secrets: Map<string, StoredSecret>,
  reads: SecretReads = { get: 0, getField: 0 },
): SecretStore {
  let minted = 0;
  return unused<SecretStore>({
    storeId: "test",
    mintRef: (meta) => ({
      storeId: "test",
      path: `${meta.purpose}-${++minted}`,
      field: "",
    }),
    put: async (ref, fields, meta) =>
      void secrets.set(ref.path, {
        fields,
        annotations: meta.extraAnnotations ?? {},
        labels: meta.extraLabels ?? {},
        purpose: meta.purpose,
      }),
    get: async (ref) => {
      reads.get++;
      return secrets.get(ref.path)?.fields ?? null;
    },
    putFields: async (ref, fields) =>
      void secrets.set(ref.path, {
        fields: { ...(secrets.get(ref.path)?.fields ?? {}), ...fields },
        annotations: secrets.get(ref.path)?.annotations ?? {},
        purpose: secrets.get(ref.path)?.purpose ?? "connection",
      }),
    getField: async (ref) => {
      reads.getField++;
      return secrets.get(ref.path)?.fields[ref.field] ?? null;
    },
    delete: async (ref) => void secrets.delete(ref.path),
  });
}

export function serviceHarness(opts: {
  templates: ConnectionTemplateRegistry;
  ownerId?: string;
  mirroredChildren?: (agentId: string) => Promise<string[]>;
  connectionChildren?: (agentId: string) => Promise<string[]>;
  parentOf?: (agentId: string) => Promise<string | null>;
  store?: ConnectionsStore;
  lock?: XactLock;
  brandName: string;
  curveBenderDeploymentKey?: string | null;
  damKey?: DamKeyPort;
  mcpToolLister?: McpToolLister;
  insert?: (row: Connection) => Promise<void>;
  fanOutApply?: (agentId: string) => Promise<void>;
  fanOutProject?: (agentId: string, connectionIds: string[]) => Promise<void>;
  fanOutPublish?: (agentId: string) => Promise<void>;
  adoptDamKey?: (input: {
    id: string;
    keyId: string;
    previousKeyId: string | null;
  }) => Promise<void>;
  providerModelCatalog?: ProviderModelCatalog;
  githubAppEngine?: Partial<GitHubAppEngine>;
}) {
  const store = opts.store ?? newConnectionsStore();
  const { rows, grants, grantAccess, grantAnswers, grantScopes, secrets } =
    store;
  const secretReads: SecretReads = { get: 0, getField: 0 };
  const fannedOut: string[] = [];
  const grantKey = (connectionId: string, agentId: string) =>
    `${connectionId}|${agentId}`;
  const agentsOf = (connectionId: string) =>
    [...grants]
      .map((g) => g.split("|"))
      .filter(([c]) => c === connectionId)
      .map(([, a]) => a!);
  const svc = createConnectionsService({
    parentOf: opts.parentOf ?? noConnectionsParent,
    harnesses: { default: "claude-code", harnesses: [] },
    isOwnedAgent: async () => true,
    ownerId: opts.ownerId ?? "owner",
    templates: opts.templates,
    repo: unused<ConnectionsRepository>({
      insert:
        opts.insert ??
        (async (c) => {
          if ([...rows.values()].some((r) => r.name === c.name))
            throw Object.assign(new Error("duplicate"), { code: "23505" });
          rows.set(c.id, c);
        }),
      get: async (id, ownerId) => {
        const row = rows.get(id);
        return row?.ownerId === ownerId ? row : null;
      },
      getById: async (id) => rows.get(id) ?? null,
      listByOwner: async () => [...rows.values()],
      listChildren: async (parentId) =>
        [...rows.values()].filter((c) => c.parentId === parentId),
      listByOwnerOldestFirst: async () => [...rows.values()],
      mergeInputs: async (id, patch) =>
        void rows.set(id, {
          ...rows.get(id)!,
          inputs: { ...rows.get(id)!.inputs, ...patch },
        }),
      adoptDamKey:
        opts.adoptDamKey ??
        (async ({ id, keyId }) => {
          const row = rows.get(id);
          if (!row) return;
          rows.set(id, { ...row, inputs: { ...row.inputs, apiKeyId: keyId } });
        }),
      updateContributions: async (id, contributions) =>
        void rows.set(id, { ...rows.get(id)!, contributions }),
      updateAuth: async (id, auth) =>
        void rows.set(id, { ...rows.get(id)!, auth }),
      updateToolList: async (id, list) => {
        const row = rows.get(id)!;
        rows.set(id, { ...row, toolAccess: { ...row.toolAccess, ...list } });
      },
      setToolMode: async (id, mode) => {
        const row = rows.get(id)!;
        rows.set(id, {
          ...row,
          toolAccess: {
            tools: null,
            listedAt: null,
            listError: null,
            ...row.toolAccess,
            mode,
          },
        });
        for (const key of grantAccess.keys())
          if (key.startsWith(`${id}|`)) {
            grantAccess.set(key, null);
            grantAnswers.delete(key);
          }
      },
      updateName: async (id, name) =>
        void rows.set(id, { ...rows.get(id)!, name }),
      delete: async (id) => {
        rows.delete(id);
        for (const g of grants) if (g.startsWith(`${id}|`)) grants.delete(g);
      },
      grant: async (c, a, toolAccess, own) => {
        if (grants.has(grantKey(c, a))) return;
        grants.add(grantKey(c, a));
        grantAccess.set(grantKey(c, a), toolAccess);
        if (own) grantScopes.set(grantKey(c, a), own);
      },
      revoke: async (c, a) => {
        grants.delete(grantKey(c, a));
        grantAccess.delete(grantKey(c, a));
        grantAnswers.delete(grantKey(c, a));
        grantScopes.delete(grantKey(c, a));
      },
      setGrantToolAccess: async (c, a, toolAccess) => {
        const key = grantKey(c, a);
        if (!grants.has(key)) return false;
        const before = grantAccess.get(key);
        const stored = (before ? rowsOfAccess(before) : []).map((row) => ({
          ...row,
          id: JSON.stringify([row.toolGroup, row.tool, row.operation]),
        }));
        const { deleted } = rewriteOfRows(stored, rowsOfAccess(toolAccess));
        const gone = new Set(
          deleted.map((row) =>
            JSON.stringify([row.toolGroup, row.tool, row.operation]),
          ),
        );
        grantAnswers.set(
          key,
          (grantAnswers.get(key) ?? []).filter((answer) => {
            if (!answer.rule) return true;
            const scope = scopeOfAnswerRule(answer.rule);
            return !gone.has(
              JSON.stringify([scope.toolGroup, scope.tool, scope.operation]),
            );
          }),
        );
        grantAccess.set(key, toolAccess);
        return true;
      },
      listToolAnswers: async (agentId) =>
        [...grantAnswers.values()]
          .flat()
          .filter((answer) => answer.agentId === agentId),
      resetToolAnswer: async (c, a, rule) => {
        const key = grantKey(c, a);
        const answers = grantAnswers.get(key) ?? [];
        const found = answers.find(
          (answer) =>
            answer.rule &&
            JSON.stringify(scopeOfAnswerRule(answer.rule)) ===
              JSON.stringify(scopeOfAnswerRule(rule)),
        );
        if (!found) return null;
        grantAnswers.set(
          key,
          answers.filter((answer) => answer !== found),
        );
        return found;
      },
      setGrantScope: async (c, a, scope, derivedKey) => {
        if (!grants.has(grantKey(c, a))) return false;
        if (derivedKey === null) grantScopes.delete(grantKey(c, a));
        else grantScopes.set(grantKey(c, a), { scope, derivedKey });
        return true;
      },
      listGrantedConnections: async (agentId) =>
        [...rows.values()]
          .filter((c) => grants.has(grantKey(c.id, agentId)))
          .map((connection) => ({
            connection,
            toolAccess:
              grantAccess.get(grantKey(connection.id, agentId)) ?? null,
          })),
      listAgentGrants: async (agentId) =>
        [...rows.keys()]
          .filter((c) => grants.has(grantKey(c, agentId)))
          .map((connectionId) => ({
            connectionId,
            grantedAt: new Date(0),
            preferred: false,
            toolAccess:
              grantAccess.get(grantKey(connectionId, agentId)) ?? null,
            scope:
              grantScopes.get(grantKey(connectionId, agentId))?.scope ?? null,
            derivedKey:
              grantScopes.get(grantKey(connectionId, agentId))?.derivedKey ??
              null,
          })),
      listGrantKeys: async (c) => [
        ...new Set(
          [...grantScopes]
            .filter(([k]) => k.startsWith(`${c}|`))
            .map(([, v]) => v.derivedKey),
        ),
      ],
      listAgentsForConnection: async (id) =>
        rows.has(id) ? ["agent-1", ...agentsOf(id)] : [],
      listConnectionsForAgent: async (agentId) =>
        [...rows.values()].filter((c) => grants.has(grantKey(c.id, agentId))),
    }),
    secretStore: memorySecretStore(secrets, secretReads),
    fanOut: createContributionFanOut({
      port: unused<FanOutPort>({
        setConnectionGrants: async (agentId, connectionIds) => {
          fannedOut.push(agentId);
          if (opts.fanOutProject)
            await opts.fanOutProject(agentId, connectionIds);
        },
        syncEgressHosts: async (input) => {
          if (opts.fanOutApply) await opts.fanOutApply(input.agentId);
        },
      }),
      runtimeMutator: unused<RuntimeMutator>({
        bump: async (agentId) => {
          if (opts.fanOutPublish) await opts.fanOutPublish(agentId);
          return 0;
        },
        enqueueAfterCommit: async () => {},
      }),
    }),
    oauthFlow: unused(),
    oauthEngine: unused(),
    githubAppEngine: unused<GitHubAppEngine>(opts.githubAppEngine ?? {}),
    s3CredentialProbe: unused(),
    providerBalance: unused(),
    credentialProbe: { probe: async () => ({ status: "passed" }) },
    providerKeyProbe: { probe: async () => ({ ok: true }) },
    providerModelCatalog: opts.providerModelCatalog ?? unused(),
    oauthCallbackUrl: "https://example.com/callback",
    brandName: opts.brandName,
    connectionLock: opts.lock ?? keyedMutex(),
    resolveKbShare: unused(),
    curveBenderDeploymentKey: opts.curveBenderDeploymentKey ?? null,
    ...(opts.damKey ? { damKey: opts.damKey } : {}),
    ...(opts.mirroredChildren
      ? { mirroredChildren: opts.mirroredChildren }
      : {}),
    ...(opts.connectionChildren
      ? { connectionChildren: opts.connectionChildren }
      : {}),
    mcpToolLister: opts.mcpToolLister ?? fakeMcpToolLister(),
  });
  return {
    svc,
    store,
    rows,
    grants,
    grantAccess,
    grantAnswers,
    secrets,
    fannedOut,
    secretReads,
  };
}
