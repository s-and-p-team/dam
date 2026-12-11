import { describe, expect, it, vi } from "vitest";
import type { KubeObject } from "../../modules/agents/infrastructure/k8s.js";
import type { AgentRows } from "../../modules/agent-store/rows.js";
import { rowsFromResource } from "../../modules/agent-store/rows.js";

// TEST_OVERVIEW: the row-backed cache is what announces an Agent to the rest of the api-server — the browser hint, the Ready watch, the out-of-memory report and the removal event all hang off its observations. A relist reads the whole fleet every thirty seconds, and the one thing it must not do is announce an Agent that did not change: that is a hint per Agent per relist, waking every reader of it onto a refetch.

const rowsOf = (patch: Partial<KubeObject>): AgentRows => {
  const resource: KubeObject = {
    metadata: {
      name: "agent-abc",
      uid: "0f8fad5b-d9cb-469f-a165-70867728950e",
      generation: 12,
      creationTimestamp: "2026-10-01T08:00:00Z",
      labels: { "agent-platform.ai/owner": "sub-1" },
      annotations: {
        "agent-platform.ai/last-activity": "2026-10-24T10:00:00Z",
      },
    } as unknown as KubeObject["metadata"],
    spec: {
      image: "agent:1",
      name: "Doc helper",
      resources: { limits: { cpu: "1500m", memory: "6Gi" } },
      backend: { type: "vm" },
    },
    status: {
      observedGeneration: 12,
      conditions: [
        {
          type: "Ready",
          status: "True",
          reason: "MachineReady",
          message: "the machine answers",
          observedGeneration: 12,
          lastTransitionTime: "2026-10-24T09:00:00Z",
        },
      ],
    },
    ...patch,
  } as KubeObject;
  const mapping = rowsFromResource(
    resource,
    { cpuLimit: "1", memoryLimit: "2Gi" },
    "2026-10-24T12:00:00.000Z",
  );
  if (!mapping.rows) throw new Error("the fixture is refused as rows");
  return mapping.rows;
};

const agentRows = (
  id: string,
  owner: string,
  patch: { image?: string; activity?: string; signalsVersion?: number } = {},
): AgentRows => {
  const rows = rowsOf({
    metadata: {
      name: id,
      uid: "0f8fad5b-d9cb-469f-a165-70867728950e",
      generation: 1,
      creationTimestamp: "2026-10-01T08:00:00Z",
      labels: { "agent-platform.ai/owner": owner },
      annotations: {
        "agent-platform.ai/last-activity":
          patch.activity ?? "2026-10-24T10:00:00.000Z",
      },
    } as unknown as KubeObject["metadata"],
    spec: {
      image: patch.image ?? "agent:1",
      name: id,
      resources: { limits: { cpu: "1500m", memory: "6Gi" } },
      backend: { type: "vm" },
    },
  });
  return {
    ...rows,
    signals: { ...rows.signals, version: patch.signalsVersion ?? 1 },
  };
};

const deferred = () => {
  let resolve!: () => void;
  let reject!: (cause: Error) => void;
  const promise = new Promise<void>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
};

const world = async () => {
  let fleet: AgentRows[] = [rowsOf({})];
  let onRead: () => void | Promise<void> = () => {};
  let onReadOne: () => void | Promise<void> = () => {};
  let reads = 0;
  let directReads = 0;
  const observed: Array<{ kind: string; id: string | undefined }> = [];
  vi.resetModules();
  vi.doMock("../../modules/agent-store/control-read.js", () => ({
    readAgentRows: async () => {
      const seen = fleet;
      reads += 1;
      await onRead();
      return seen;
    },
    readOneAgent: async (_db: unknown, id: string) => {
      const seen = fleet.find((row) => row.agent.id === id) ?? null;
      directReads += 1;
      await onReadOne();
      return seen;
    },
  }));
  const { createControlAgentStateCache } =
    await import("../../modules/agent-store/cache.js");
  const cache = createControlAgentStateCache({
    db: {
      transaction: async (fn: (tx: unknown) => unknown) => fn({}),
    } as never,
    feed: {
      start: async () => {},
      stop: async () => {},
      whenChanged: () => ({
        changed: new Promise<void>(() => {}),
        cancel() {},
      }),
    },
    observe: (kind, obj) =>
      void observed.push({ kind, id: obj.metadata?.name }),
    log: () => {},
  });
  return {
    cache,
    observed,
    setFleet: (next: AgentRows[]) => {
      fleet = next;
    },
    setOnRead: (hook: () => void | Promise<void>) => {
      onRead = hook;
    },
    setOnReadOne: (hook: () => void | Promise<void>) => {
      onReadOne = hook;
    },
    reads: () => reads,
    directReads: () => directReads,
  };
};

/* UNIT_BOUNDARY_DESCRIPTION: a cache where a direct read with the earlier ticket installed agent-x and a whole-fleet read with a later ticket, whose snapshot came first, then landed without it, with no notification of agent-x in between. The database no longer holds agent-x. */
const disputedAgent = async () => {
  const w = await world();
  const { cache, setFleet, setOnRead, setOnReadOne } = w;
  await cache.snapshot();
  setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
  const direct = deferred();
  setOnReadOne(() => direct.promise);
  const got = cache.get("agent-x");
  setOnReadOne(() => {});
  setFleet([rowsOf({})]);
  const fleetRead = deferred();
  setOnRead(() => fleetRead.promise);
  const landing = cache.snapshot();
  setOnRead(() => {});
  direct.resolve();
  await got;
  fleetRead.resolve();
  await landing;
  return w;
};

describe("the row-backed Agent cache", () => {
  // TEST_SCENARIO: The relist exists as a drift backstop, and an idle fleet is what it almost always sees. A relist that finds every row exactly as it left it must announce nothing, or every owner's browser refetches its Agents every thirty seconds for no change at all. Before the fix this observed one `update` per Agent per relist.
  it("announces nothing when a relist finds an unchanged fleet", async () => {
    const { cache, observed } = await world();
    await cache.snapshot();
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
    await cache.snapshot();
    await cache.snapshot();
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
  });

  // TEST_SCENARIO: The backstop's whole point is a change whose notification was missed. A row that moved while nothing announced it must still be announced by the next relist, and so must a row that appeared or went.
  it("announces what a relist finds changed, added or gone", async () => {
    const { cache, observed, setFleet } = await world();
    await cache.snapshot();
    setFleet([
      rowsOf({
        metadata: {
          name: "agent-abc",
          uid: "0f8fad5b-d9cb-469f-a165-70867728950e",
          generation: 13,
          creationTimestamp: "2026-10-01T08:00:00Z",
          labels: { "agent-platform.ai/owner": "sub-1" },
        } as unknown as KubeObject["metadata"],
        spec: {
          image: "agent:2",
          name: "Doc helper",
          resources: { limits: { cpu: "1500m", memory: "6Gi" } },
          backend: { type: "vm" },
        },
      }),
      rowsOf({
        metadata: {
          name: "agent-def",
          uid: "3c1c8a41-2d6f-4a1e-9b1e-1f5e2f9a7c33",
          generation: 1,
          creationTimestamp: "2026-11-30T10:00:00Z",
          labels: { "agent-platform.ai/owner": "sub-1" },
        } as unknown as KubeObject["metadata"],
      }),
    ]);
    await cache.snapshot();
    expect(observed.slice(1)).toEqual([
      { kind: "update", id: "agent-abc" },
      { kind: "add", id: "agent-def" },
    ]);
    setFleet([]);
    await cache.snapshot();
    expect(observed.slice(3)).toEqual([
      { kind: "delete", id: "agent-abc" },
      { kind: "delete", id: "agent-def" },
    ]);
  });

  // TEST_SCENARIO: A targeted read after a notification is the prompt path, and a waiter polls it for the version it waits on. Neither may turn one read into one hint per poll.
  it("announces a live re-read once, however often it is read", async () => {
    const { cache, observed } = await world();
    await cache.snapshot();
    await cache.awaitObserved("agent-abc", "12");
    await cache.awaitObserved("agent-abc", "12");
    await cache.get("agent-abc");
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
  });

  // TEST_SCENARIO: An activity bump is a write of its own: it moves the last-activity annotation and the signals version, and the cache must install both. What might notice is every open tab, and a hint for it would wake them onto a refetch of a list that shows nothing different — the custom resource's watch publishes nothing for such a change, so the relist must answer the same way.
  it("publishes no hint for an activity-only change a relist finds", async () => {
    const { cache, observed, setFleet } = await world();
    setFleet([agentRows("agent-abc", "sub-1", { signalsVersion: 4 })]);
    await cache.snapshot();
    setFleet([
      agentRows("agent-abc", "sub-1", {
        activity: "2026-10-24T11:00:00.000Z",
        signalsVersion: 5,
      }),
    ]);
    await cache.snapshot();
    expect(cache.peekCached("agent-abc")).toMatchObject({
      metadata: {
        annotations: {
          "agent-platform.ai/last-activity": "2026-10-24T11:00:00.000Z",
        },
      },
      status: { signalVersion: 5 },
    });
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
  });

  // TEST_SCENARIO: The same bump read by the targeted path, which is how a reader reaches an Agent it was told about: it must install the new values and announce nothing, or every poll of a working Agent wakes its owner's tabs.
  it("publishes no hint for an activity-only change a targeted read finds", async () => {
    const { cache, observed, setFleet } = await world();
    setFleet([agentRows("agent-abc", "sub-1", { signalsVersion: 4 })]);
    await cache.snapshot();
    setFleet([
      agentRows("agent-abc", "sub-1", {
        activity: "2026-10-24T11:00:00.000Z",
        signalsVersion: 5,
      }),
    ]);
    cache.invalidate("agent-abc");
    await cache.get("agent-abc");
    expect(cache.peekCached("agent-abc")).toMatchObject({
      metadata: {
        annotations: {
          "agent-platform.ai/last-activity": "2026-10-24T11:00:00.000Z",
        },
      },
      status: { signalVersion: 5 },
    });
    expect(observed).toEqual([{ kind: "add", id: "agent-abc" }]);
  });

  // TEST_SCENARIO: An activity bump rides along with the writes that matter — a pin, an image, a stop request — and each of those still changes what a browser shows. The suppression must be about the activity alone, so such a change is announced exactly once.
  it("publishes one hint for an activity bump that changed something else", async () => {
    const { cache, observed, setFleet } = await world();
    setFleet([agentRows("agent-abc", "sub-1", { signalsVersion: 4 })]);
    await cache.snapshot();
    setFleet([
      agentRows("agent-abc", "sub-1", {
        activity: "2026-10-24T11:00:00.000Z",
        signalsVersion: 5,
        image: "agent:2",
      }),
    ]);
    await cache.snapshot();
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "update", id: "agent-abc" },
    ]);
  });

  // TEST_SCENARIO: On a busy fleet a change lands during almost every whole-fleet read. Such a read is still what the fleet was when it started, so it is stored and only the changed Agent is left stale. A list must answer from it with one read rather than discard it, try again and refuse, which cost every caller up to three reads and an error until the next relist. Before the fix this list refused.
  it("answers the fleet with one read when every read is overtaken", async () => {
    const { cache, setOnRead, reads } = await world();
    setOnRead(() => cache.invalidate(null));
    const listed = await cache.list();
    expect(listed.map((obj) => obj.metadata?.name)).toEqual(["agent-abc"]);
    expect(reads()).toBe(1);
  });

  // TEST_SCENARIO: Every open tab and the Sentry onboarder list the fleet, and they arrive together after a change. Callers of a stale cache share the whole-fleet read in flight, so the read cost does not grow with readers. Before the fix each of these lists read the whole fleet.
  it("shares one whole-fleet read between concurrent lists", async () => {
    const { cache, reads } = await world();
    const lists = await Promise.all([
      cache.list(),
      cache.list(),
      cache.list("sub-1"),
      cache.list(),
    ]);
    for (const listed of lists)
      expect(listed.map((obj) => obj.metadata?.name)).toEqual(["agent-abc"]);
    expect(reads()).toBe(1);
  });

  // TEST_SCENARIO: A shared read is a view of the fleet when it started. A caller that comes after a change was announced must see that change, so it must not join a read that started before it, and starts its own.
  it("does not answer a list from a shared read that started before its change", async () => {
    const { cache, setFleet, setOnRead } = await world();
    const first = deferred();
    setOnRead(() => first.promise);
    const before = cache.list();
    setOnRead(() => {});
    setFleet([rowsOf({}), agentRows("agent-def", "sub-1")]);
    cache.invalidate("agent-def");
    const after = await cache.list();
    expect(after.map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
      "agent-def",
    ]);
    first.resolve();
    await before;
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
      "agent-def",
    ]);
  });

  // TEST_SCENARIO: A shared read that fails must fail the callers that joined it, and nobody else: a caller that needed a newer read has its own, and one that comes after the failure reads again rather than inherit the error.
  it("fails only the lists that joined a failed read", async () => {
    const { cache, setOnRead } = await world();
    const failing = deferred();
    setOnRead(() => failing.promise);
    const joined = [cache.list(), cache.list()];
    setOnRead(() => {});
    cache.invalidate("agent-abc");
    const newer = cache.list();
    failing.reject(new Error("the database went away"));
    for (const list of joined)
      await expect(list).rejects.toThrow(/the database went away/);
    expect((await newer).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
    ]);
    setOnRead(() => {});
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
    ]);
  });

  // TEST_SCENARIO: Before any whole-fleet read was stored the cache holds no Agents. A list then must never answer an empty fleet while Agents exist, or Sentry's onboarding would drop every one of them; when the read fails it refuses. The failed read is not joined again: the next list reads again and answers.
  it("refuses a list when no whole-fleet read was ever stored", async () => {
    const { cache, setOnRead } = await world();
    setOnRead(() => {
      throw new Error("the database went away");
    });
    await expect(cache.list()).rejects.toThrow(/the database went away/);
    await expect(cache.list()).rejects.toThrow(/the database went away/);
    setOnRead(() => {});
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
    ]);
  });

  // TEST_SCENARIO: A list whose fresh read a change overtook used to answer from the map before it, which can hold an Agent already deleted. The read is stored instead, so the list answers what the fleet was when its read started.
  it("does not answer a deleted Agent after an overtaken read", async () => {
    const { cache, setFleet, setOnRead } = await world();
    await cache.list();
    setFleet([]);
    cache.invalidate("agent-abc");
    setOnRead(() => cache.invalidate("agent-other"));
    expect(await cache.list()).toEqual([]);
  });

  // TEST_SCENARIO: A whole-fleet read starts, an Agent is created, and a newer direct read installs it. When the older read finishes it must not store its view, which has no such Agent, over the newer one: the Agent would be missing from every list until its notification arrives. Before the fix it was missing.
  it("keeps an Agent a newer direct read installed when an older read lands", async () => {
    const { cache, setFleet, setOnRead, observed } = await world();
    const older = deferred();
    setOnRead(() => older.promise);
    const landing = cache.snapshot();
    setOnRead(() => {});
    setFleet([rowsOf({}), agentRows("agent-new", "sub-1")]);
    expect((await cache.get("agent-new"))?.metadata?.name).toBe("agent-new");
    older.resolve();
    await landing;
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-new",
      "agent-abc",
    ]);
    expect(cache.peekCached("agent-new")?.metadata?.name).toBe("agent-new");
    expect(observed).toEqual([
      { kind: "add", id: "agent-new" },
      { kind: "add", id: "agent-abc" },
    ]);
  });

  // TEST_SCENARIO: The same race against a newer whole-fleet read: older reads land last, in any order, and must change nothing the newer one stored.
  it("keeps what a newer whole-fleet read stored when older ones land", async () => {
    const { cache, setFleet, setOnRead, observed } = await world();
    const oldest = deferred();
    setOnRead(() => oldest.promise);
    const oldestLanding = cache.snapshot();
    const older = deferred();
    setOnRead(() => older.promise);
    const olderLanding = cache.snapshot();
    setOnRead(() => {});
    setFleet([rowsOf({}), agentRows("agent-new", "sub-1")]);
    await cache.snapshot();
    oldest.resolve();
    await oldestLanding;
    older.resolve();
    await olderLanding;
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
      "agent-new",
    ]);
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-new" },
    ]);
  });

  // TEST_SCENARIO: A deletion a newer direct read found is newer too. An older whole-fleet read that still holds the Agent must not bring it back, nor announce it again.
  it("keeps a deletion a newer direct read found when an older read lands", async () => {
    const { cache, setFleet, setOnRead, observed } = await world();
    await cache.snapshot();
    const older = deferred();
    setOnRead(() => older.promise);
    cache.invalidate("agent-abc");
    const landing = cache.snapshot();
    setOnRead(() => {});
    setFleet([]);
    expect(await cache.get("agent-abc")).toBeNull();
    older.resolve();
    await landing;
    expect(await cache.list()).toEqual([]);
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "delete", id: "agent-abc" },
    ]);
  });

  // TEST_SCENARIO: A direct read can be slower than a whole-fleet read that started after it. When it lands it must not put back the older version of the Agent over the newer one the whole-fleet read stored.
  it("keeps what a newer whole-fleet read stored when an older direct read lands", async () => {
    const { cache, setFleet, setOnReadOne } = await world();
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:1" })]);
    await cache.snapshot();
    cache.invalidate("agent-abc");
    const slow = deferred();
    setOnReadOne(() => slow.promise);
    const direct = cache.get("agent-abc");
    setOnReadOne(() => {});
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:2" })]);
    await cache.snapshot();
    slow.resolve();
    await direct;
    expect(cache.peekCached("agent-abc")?.spec).toMatchObject({
      image: "agent:2",
    });
  });

  // TEST_SCENARIO: A read's ticket is taken when the code starts it, but its database snapshot at its first query. So a direct read with the earlier ticket can see an Agent just created while a whole-fleet read with a later ticket, whose snapshot came first, does not, and the Agent's notification lands while that read runs. The whole-fleet read must not remove the Agent or announce its deletion: it leaves it stale, and the next read settles it. Before the fix it announced a delete and dropped the Agent.
  it("does not delete an Agent a direct read installed when a whole-fleet read with an older snapshot lands", async () => {
    const { cache, setFleet, setOnRead, setOnReadOne, observed, reads } =
      await world();
    await cache.snapshot();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const direct = deferred();
    setOnReadOne(() => direct.promise);
    const got = cache.get("agent-x");
    setOnReadOne(() => {});
    setFleet([rowsOf({})]);
    const fleetRead = deferred();
    setOnRead(() => fleetRead.promise);
    const landing = cache.snapshot();
    setOnRead(() => {});
    direct.resolve();
    expect((await got)?.metadata?.name).toBe("agent-x");
    cache.invalidate("agent-x");
    fleetRead.resolve();
    await landing;
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
    ]);
    expect(cache.peekCached("agent-x")?.metadata?.name).toBe("agent-x");
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const before = reads();
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
      "agent-x",
    ]);
    expect(reads()).toBe(before + 1);
  });

  // TEST_SCENARIO: The same inversion with no notification yet. The Agent stays until a read settles it, and when the next whole-fleet read, started after nothing else touched it, still finds it absent, it is removed and its deletion announced.
  it("settles an Agent a whole-fleet read disputed at the next whole-fleet read", async () => {
    const { cache, observed } = await disputedAgent();
    expect(cache.peekCached("agent-x")?.metadata?.name).toBe("agent-x");
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
    ]);
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
      { kind: "delete", id: "agent-x" },
    ]);
  });

  // TEST_SCENARIO: A disputed Agent is not current, so a get reads it from the database rather than answer the entry the whole-fleet read could not confirm.
  it("reads a disputed Agent directly on a get", async () => {
    const { cache } = await disputedAgent();
    expect(await cache.get("agent-x")).toBeNull();
  });

  // TEST_SCENARIO: Two whole-fleet reads can invert the same way: the one with the earlier ticket takes the later snapshot and stores an Agent just created, then the one with the later ticket, whose snapshot came first, lands without it after the Agent's notification arrived. It must not remove the Agent or announce its deletion either.
  it("does not delete an Agent announced during a whole-fleet read with an older snapshot", async () => {
    const { cache, setFleet, setOnRead, observed } = await world();
    await cache.snapshot();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const earlier = deferred();
    setOnRead(() => earlier.promise);
    const earlierLanding = cache.snapshot();
    setFleet([rowsOf({})]);
    const later = deferred();
    setOnRead(() => later.promise);
    const laterLanding = cache.snapshot();
    setOnRead(() => {});
    earlier.resolve();
    await earlierLanding;
    cache.invalidate("agent-x");
    later.resolve();
    await laterLanding;
    expect(cache.peekCached("agent-x")?.metadata?.name).toBe("agent-x");
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
    ]);
  });

  // TEST_SCENARIO: Before the first whole-fleet read is stored, the feed may not have been listening, so a change committed then is never announced. Until a whole-fleet read is stored, a get must read the Agent from the database every time rather than answer what an earlier direct read installed.
  it("reads an Agent directly on every get before a whole-fleet read was stored", async () => {
    const { cache, setFleet } = await world();
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:1" })]);
    expect((await cache.get("agent-abc"))?.spec).toMatchObject({
      image: "agent:1",
    });
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:2" })]);
    expect((await cache.get("agent-abc"))?.spec).toMatchObject({
      image: "agent:2",
    });
  });

  // TEST_SCENARIO: A list whose read is in flight when the api-server stops must fail with a reason that says so, and never answer an empty fleet.
  it("refuses a list that was reading when the cache stopped", async () => {
    const { cache, setOnRead } = await world();
    const reading = deferred();
    setOnRead(() => reading.promise);
    const listing = cache.list();
    await cache.stop();
    reading.resolve();
    await expect(listing).rejects.toThrow(/the agent store is stopping/);
  });

  // TEST_SCENARIO: Two whole-fleet reads are in flight, both with snapshots older than an Agent a slower direct read then installs. The first lands without it and disputes it. The second started before that dispute, so it must not settle it: it must not drop the Agent or announce a delete, and a list must not join it but read again. Before the fix the second read dropped the Agent, announced its deletion, and the list that joined it answered without it.
  it("does not settle a dispute with a read that started before it", async () => {
    const { cache, setFleet, setOnRead, setOnReadOne, observed } =
      await world();
    await cache.snapshot();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const direct = deferred();
    setOnReadOne(() => direct.promise);
    const got = cache.get("agent-x");
    setOnReadOne(() => {});
    setFleet([rowsOf({})]);
    const first = deferred();
    setOnRead(() => first.promise);
    const firstLanding = cache.snapshot();
    const second = deferred();
    setOnRead(() => second.promise);
    const secondLanding = cache.snapshot();
    setOnRead(() => {});
    direct.resolve();
    await got;
    first.resolve();
    await firstLanding;
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const listing = cache.list();
    second.resolve();
    await secondLanding;
    expect(cache.peekCached("agent-x")?.metadata?.name).toBe("agent-x");
    expect((await listing).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
      "agent-x",
    ]);
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
    ]);
  });

  // TEST_SCENARIO: The mirror case. A direct read with the earlier ticket and the newer snapshot finds an Agent deleted, and a whole-fleet read with a later ticket, whose snapshot came first, still holds it. The whole-fleet read must not put the Agent back or announce it again; the next read settles it. Before the fix it announced the Agent's deletion, its return and its deletion again.
  it("does not put back an Agent a direct read found deleted", async () => {
    const { cache, setFleet, setOnRead, setOnReadOne, observed } =
      await world();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    await cache.snapshot();
    cache.invalidate("agent-x");
    setFleet([rowsOf({})]);
    const direct = deferred();
    setOnReadOne(() => direct.promise);
    const got = cache.get("agent-x");
    setOnReadOne(() => {});
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const fleetRead = deferred();
    setOnRead(() => fleetRead.promise);
    const landing = cache.snapshot();
    setOnRead(() => {});
    direct.resolve();
    expect(await got).toBeNull();
    fleetRead.resolve();
    await landing;
    expect(cache.peekCached("agent-x")).toBeNull();
    setFleet([rowsOf({})]);
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
    ]);
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
      { kind: "delete", id: "agent-x" },
    ]);
  });

  // TEST_SCENARIO: The same for a newer version: a whole-fleet read with an older snapshot must not roll back, or announce, a version a direct read installed since the last whole-fleet read.
  it("does not roll back a version a direct read installed", async () => {
    const { cache, setFleet, setOnRead, setOnReadOne, observed } =
      await world();
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:1" })]);
    await cache.snapshot();
    cache.invalidate("agent-abc");
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:2" })]);
    const direct = deferred();
    setOnReadOne(() => direct.promise);
    const got = cache.get("agent-abc");
    setOnReadOne(() => {});
    setFleet([agentRows("agent-abc", "sub-1", { image: "agent:1" })]);
    const fleetRead = deferred();
    setOnRead(() => fleetRead.promise);
    const landing = cache.snapshot();
    setOnRead(() => {});
    direct.resolve();
    await got;
    fleetRead.resolve();
    await landing;
    expect(cache.peekCached("agent-abc")?.spec).toMatchObject({
      image: "agent:2",
    });
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "update", id: "agent-abc" },
    ]);
  });

  // TEST_SCENARIO: A direct read that starts after a dispute settles it: the Agent is current again, so the next get answers from the cache and a list needs no whole-fleet read.
  it("settles a dispute with a direct read started after it", async () => {
    const { cache, setFleet, reads, directReads } = await disputedAgent();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    expect((await cache.get("agent-x"))?.metadata?.name).toBe("agent-x");
    const direct = directReads();
    const fleet = reads();
    expect((await cache.get("agent-x"))?.metadata?.name).toBe("agent-x");
    expect(
      (await cache.list()).map((obj) => obj.metadata?.name).sort(),
    ).toEqual(["agent-abc", "agent-x"]);
    expect(directReads()).toBe(direct);
    expect(reads()).toBe(fleet);
  });

  // TEST_SCENARIO: A change announced after a direct read installed an Agent, and before a whole-fleet read started, proves that read's snapshot is the newer one: the notification follows the commit. Its view is stored, not disputed. Before the fix a list answered the direct read's older version.
  it("stores a newer version a whole-fleet read found after an announced change", async () => {
    const { cache, setFleet } = await world();
    setFleet([agentRows("agent-x", "sub-1", { image: "agent:1" })]);
    await cache.snapshot();
    cache.invalidate("agent-x");
    setFleet([agentRows("agent-x", "sub-1", { image: "agent:2" })]);
    expect((await cache.get("agent-x"))?.spec).toMatchObject({
      image: "agent:2",
    });
    setFleet([agentRows("agent-x", "sub-1", { image: "agent:3" })]);
    cache.invalidate("agent-x");
    const listed = await cache.list();
    expect(listed.map((obj) => obj.spec)).toMatchObject([{ image: "agent:3" }]);
  });

  // TEST_SCENARIO: The same for an Agent created after a direct read found none. Before the fix a list answered without it.
  it("stores an Agent a whole-fleet read found created after an announced change", async () => {
    const { cache, setFleet } = await world();
    setFleet([]);
    await cache.snapshot();
    expect(await cache.get("agent-x")).toBeNull();
    setFleet([agentRows("agent-x", "sub-1")]);
    cache.invalidate("agent-x");
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-x",
    ]);
  });

  // TEST_SCENARIO: The same for an Agent the cache held, that a direct read found deleted and that was then created again. Before the fix a list answered without it.
  it("stores an Agent created again after a direct read found it deleted", async () => {
    const { cache, setFleet } = await world();
    setFleet([agentRows("agent-x", "sub-1")]);
    await cache.snapshot();
    cache.invalidate("agent-x");
    setFleet([]);
    expect(await cache.get("agent-x")).toBeNull();
    setFleet([agentRows("agent-x", "sub-1")]);
    cache.invalidate("agent-x");
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-x",
    ]);
  });

  // TEST_SCENARIO: The same for an Agent deleted after a direct read installed it. Before the fix a list answered the deleted Agent.
  it("stores a deletion a whole-fleet read found after an announced change", async () => {
    const { cache, setFleet, observed } = await world();
    await cache.snapshot();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    expect((await cache.get("agent-x"))?.metadata?.name).toBe("agent-x");
    setFleet([rowsOf({})]);
    cache.invalidate("agent-x");
    expect((await cache.list()).map((obj) => obj.metadata?.name)).toEqual([
      "agent-abc",
    ]);
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
      { kind: "delete", id: "agent-x" },
    ]);
  });

  // TEST_SCENARIO: A request can name an id no Agent has. A direct read that finds no row for it records nothing, so such gets do not grow the cache, and nothing about that id can make a later whole-fleet read dispute the Agent once it is created. Before the fix the record held the Agent out of a list until its notification arrived.
  it("records nothing for an id no Agent had", async () => {
    const { cache, setFleet } = await world();
    await cache.snapshot();
    expect(await cache.get("agent-x")).toBeNull();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    cache.invalidate("agent-other");
    expect(
      (await cache.list()).map((obj) => obj.metadata?.name).sort(),
    ).toEqual(["agent-abc", "agent-x"]);
  });

  // TEST_SCENARIO: An Agent created and deleted before the cache held it was still named by a notification, so a direct read that finds it gone records the deletion. A whole-fleet read with a later ticket but an older snapshot that still has the Agent must not list it.
  it("does not list an Agent a notification named and a direct read found gone", async () => {
    const { cache, setFleet, setOnRead, setOnReadOne } = await world();
    await cache.snapshot();
    cache.invalidate("agent-x");
    const direct = deferred();
    setOnReadOne(() => direct.promise);
    const got = cache.get("agent-x");
    setOnReadOne(() => {});
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const fleetRead = deferred();
    setOnRead(() => fleetRead.promise);
    const landing = cache.snapshot();
    setOnRead(() => {});
    direct.resolve();
    expect(await got).toBeNull();
    fleetRead.resolve();
    await landing;
    expect(cache.peekCached("agent-x")).toBeNull();
  });

  // TEST_SCENARIO: A notification that lands while a whole-fleet read runs proves nothing about that read's snapshot, which may predate the commit. So a direct read's deletion still disputes the whole-fleet read's older view, and the Agent is not put back.
  it("keeps a direct read's deletion when its notification lands during the whole-fleet read", async () => {
    const { cache, setFleet, setOnRead, setOnReadOne, observed } =
      await world();
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    await cache.snapshot();
    cache.invalidate("agent-x");
    setFleet([rowsOf({})]);
    const direct = deferred();
    setOnReadOne(() => direct.promise);
    const got = cache.get("agent-x");
    setOnReadOne(() => {});
    setFleet([rowsOf({}), agentRows("agent-x", "sub-1")]);
    const fleetRead = deferred();
    setOnRead(() => fleetRead.promise);
    const landing = cache.snapshot();
    setOnRead(() => {});
    direct.resolve();
    expect(await got).toBeNull();
    cache.invalidate("agent-x");
    fleetRead.resolve();
    await landing;
    expect(cache.peekCached("agent-x")).toBeNull();
    expect(observed).toEqual([
      { kind: "add", id: "agent-abc" },
      { kind: "add", id: "agent-x" },
      { kind: "delete", id: "agent-x" },
    ]);
  });
});
