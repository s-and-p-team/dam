import { isDeepStrictEqual } from "node:util";
import type { Db } from "db";
import type {
  AgentChangeSubscription,
  RunningAgentStateCache,
} from "../agents/infrastructure/agent-state-cache.js";
import type { KubeObject } from "../agents/infrastructure/k8s.js";
import type { AgentObservation } from "../agents/infrastructure/out-of-memory-watch.js";
import {
  LABEL_OWNER,
  LAST_ACTIVITY_KEY,
} from "../../../../packages/api-server/src/modules/agents/infrastructure/labels.js";
import type { AgentChangeFeed } from "./feed.js";
import { readAgentRows, readOneAgent } from "./stub.ts";
import { resourceFromRows } from "./stub.ts";

const OBSERVE_TIMEOUT_MS = 2_000;

/**
 * UNIT_BOUNDARY_DESCRIPTION: what an activity bump rewrites and nothing else: the
 * last-activity annotation, and the signals version the row trigger moves on
 * every update of the row that carries it. A change confined to them is a new
 * value to read, not a reason to make every open tab read the fleet again; the
 * custom resource's watch answers the same question by leaving that annotation
 * out of the fingerprint it compares.
 */
const withoutActivity = (obj: KubeObject): KubeObject => {
  const annotations = { ...obj.metadata?.annotations };
  delete annotations[LAST_ACTIVITY_KEY];
  const status = { ...(obj.status as Record<string, unknown> | undefined) };
  delete status.signalVersion;
  return { ...obj, metadata: { ...obj.metadata, annotations }, status };
};

/**
 * UNIT_BOUNDARY_DESCRIPTION: the Agent cache the api-server's readers and its
 * wake polling share, held over the database instead of a watch on the API
 * server.
 *
 * It holds the same shape the watch-backed cache held — one Agent as the rest of
 * the api-server reads it — so nothing downstream changes when the store does.
 * A snapshot is a whole-fleet read through the feed's buffer, and a wakeable
 * waiter is released by the change that names its Agent. What it announces is
 * the Agents it found changed: a relist of an unchanged fleet costs no reader a
 * refetch, and one that finds a change whose notification was missed still
 * announces it.
 *
 * A list of a stale cache joins the newest whole-fleet read in flight when that
 * read started after the last invalidation, so concurrent lists cost one read,
 * and it starts its own read otherwise. A read that a change overtook is still
 * stored for every id no newer read installed; the overtaking change leaves its
 * id stale. So a list answers only from reads that started after every change
 * it must see, and before any whole-fleet read was stored it refuses rather
 * than answer an empty fleet.
 *
 * The version a caller waits to observe is the definition's generation, which is
 * what the custom resource's resourceVersion meant at every call site that
 * compares one: a write that bumps a rendered column bumps it, and one that only
 * moves a signal does not, exactly as before.
 */
export function createControlAgentStateCache(deps: {
  db: Db;
  feed: AgentChangeFeed;
  observe?: (kind: AgentObservation, obj: KubeObject) => void;
  log: (message: string, fields?: Record<string, unknown>) => void;
}): RunningAgentStateCache & {
  snapshot(): Promise<void>;
  invalidate(id: string | null): void;
} {
  let cached = new Map<string, KubeObject>();
  let stopped = false;
  /**
   * UNIT_BOUNDARY_DESCRIPTION: one counter orders every read start and every
   * invalidation. A read takes a ticket when it starts. An entry is current when
   * the read that installed it started after the last invalidation of its id and
   * after the last invalidation of the whole fleet. An entry is replaced only by
   * a read that started later than the read that installed it, so an older read
   * that finishes last never removes or rolls back what a newer read installed.
   * `fleetAt` is the start of the newest whole-fleet read stored, which installed
   * every id, present or absent; `installedAt` holds only the ids a newer direct
   * read installed after it. Zero means no whole-fleet read was stored yet, and
   * until one is, no entry is current: a change committed before the feed
   * listened is never announced, so only a whole-fleet read settles it.
   *
   * A read's ticket is taken in the order the code starts it, but its database
   * snapshot is taken at its first query, so a direct read with an earlier
   * ticket can see a newer database than a whole-fleet read with a later one.
   * So a whole-fleet read whose view of an Agent differs from what a direct read
   * installed since the last whole-fleet read stored neither stores nor
   * announces its view: it keeps the direct read's, and records the dispute as
   * an invalidation of that id, so only a read started after the dispute can
   * settle it and a list does not join an older one. There is no dispute when a
   * change to the Agent was announced after the direct read and before the
   * whole-fleet read started: the notification follows the commit, so that
   * read's snapshot is the newer one. A whole-fleet read also
   * keeps an Agent it finds absent when a change to that Agent was announced
   * after the read started; that invalidation already leaves it stale.
   */
  let sequence = 0;
  let fleetAt = 0;
  const installedAt = new Map<string, number>();
  const invalidatedAt = new Map<string, number>();
  let fleetInvalidatedAt = 0;
  let lastInvalidation = 0;
  let newestRead: { startedAt: number; done: Promise<void> } | undefined;
  (globalThis as any).__state = () => ({ installedAt: installedAt.size, invalidatedAt: invalidatedAt.size, cached: cached.size, fleetAt, sequence });

  const installedSeq = (id: string) => installedAt.get(id) ?? fleetAt;
  const isCurrent = (id: string) => {
    const at = installedSeq(id);
    return (
      fleetAt > 0 &&
      at > fleetInvalidatedAt &&
      at > (invalidatedAt.get(id) ?? 0)
    );
  };
  const nothingStale = () =>
    fleetAt > 0 &&
    fleetAt > fleetInvalidatedAt &&
    [...invalidatedAt.keys()].every(isCurrent);

  const observeChange = (before: KubeObject | undefined, after: KubeObject) => {
    if (!deps.observe) return;
    if (!before) deps.observe("add", after);
    else if (
      !isDeepStrictEqual(withoutActivity(before), withoutActivity(after))
    )
      deps.observe("update", after);
  };

  const readFleet = async (startedAt: number, announcedAtStart: Map<string, number>) => {
    const rows = await deps.db.transaction(async (tx) => readAgentRows(tx), {
      isolationLevel: "repeatable read",
    });
    if (stopped || startedAt < fleetAt) return;
    const next = new Map<string, KubeObject>();
    for (const row of rows) next.set(row.agent.id, resourceFromRows(row));
    const installed = new Map<string, KubeObject>();
    const disputed: string[] = [];
    const directSinceFleet = (id: string) => {
      const at = installedAt.get(id);
      if (at === undefined) return false;
      return !((announcedAtStart.get(id) ?? 0) > at);
    };
    for (const [id, obj] of cached) {
      if (installedSeq(id) > startedAt) installed.set(id, obj);
      else if (next.has(id)) continue;
      else if (directSinceFleet(id)) {
        installed.set(id, obj);
        disputed.push(id);
      } else if (
        (invalidatedAt.get(id) ?? 0) > startedAt &&
        (announcedAtStart.get(id) ?? 0) < installedSeq(id)
      )
        installed.set(id, obj);
      else deps.observe?.("delete", obj);
    }
    for (const [id, obj] of next) {
      if (installedSeq(id) > startedAt) continue;
      const before = cached.get(id);
      if (directSinceFleet(id) && !isDeepStrictEqual(before, obj)) {
        if (before) installed.set(id, before);
        disputed.push(id);
        continue;
      }
      observeChange(before, obj);
      installed.set(id, obj);
    }
    cached = installed;
    fleetAt = startedAt;
    for (const [id, at] of installedAt)
      if (at <= startedAt) installedAt.delete(id);
    for (const id of [...invalidatedAt.keys()])
      if (isCurrent(id)) invalidatedAt.delete(id);
    for (const id of disputed) invalidate(id);
  };

  /**
   * UNIT_BOUNDARY_DESCRIPTION: starts a whole-fleet read and makes it the read a
   * list may join. A failed read rejects only the callers awaiting it, and it
   * stops being joinable, so the next caller starts its own.
   */
  const startRead = () => {
    const startedAt = ++sequence;
    const read = { startedAt, done: readFleet(startedAt, new Map(invalidatedAt)) };
    newestRead = read;
    const forget = () => {
      if (newestRead === read) newestRead = undefined;
    };
    read.done.then(forget, forget);
    return read;
  };

  const snapshot = async () => startRead().done;

  const live = async (id: string): Promise<KubeObject | null> => {
    const startedAt = ++sequence;
    const row = await readOneAgent(deps.db, id);
    const resource = row === null ? null : resourceFromRows(row);
    const before = cached.get(id);
    /* UNIT_BOUNDARY_DESCRIPTION: a direct read that finds no row records it only for an Agent the cache holds or a notification named, the deletions a whole-fleet read with an older snapshot could undo. An id no Agent ever had, as a request may name, records nothing, so such gets do not grow the cache. */
    const tracked =
      resource !== null ||
      before !== undefined ||
      installedAt.has(id) ||
      invalidatedAt.has(id);
    if (!stopped && tracked && installedSeq(id) < startedAt) {
      if (resource === null) cached.delete(id);
      else cached.set(id, resource);
      installedAt.set(id, startedAt);
      if (isCurrent(id)) invalidatedAt.delete(id);
      if (resource !== null) observeChange(before, resource);
      else if (before) deps.observe?.("delete", before);
    }
    return resource;
  };

  const stopFeed = () => deps.feed.stop();

  const invalidate = (id: string | null) => {
    lastInvalidation = ++sequence;
    if (id === null) fleetInvalidatedAt = lastInvalidation;
    else invalidatedAt.set(id, lastInvalidation);
  };

  void deps.feed.start().catch((cause) => {
    deps.log("agent store: the cache could not start", {
      error: cause instanceof Error ? cause.message : String(cause),
    });
  });

  return {
    async get(id) {
      if (stopped) return null;
      const hit = cached.get(id);
      if (hit && isCurrent(id)) return hit;
      return live(id);
    },
    peekCached(id) {
      if (fleetAt === 0) return null;
      return cached.get(id) ?? null;
    },
    async list(owner) {
      if (stopped) return [];
      if (!nothingStale()) {
        const joinable = newestRead;
        await (
          joinable && joinable.startedAt > lastInvalidation
            ? joinable
            : startRead()
        ).done;
      }
      if (stopped)
        throw new Error(
          "agent store: the agent store is stopping, so there is no list to answer",
        );
      if (fleetAt === 0)
        throw new Error(
          "agent store: no read of the Agents has completed yet, so there is no list to answer",
        );
      const all = [...cached.values()];
      return owner
        ? all.filter((obj) => obj.metadata?.labels?.[LABEL_OWNER] === owner)
        : all;
    },
    whenChanged(id: string): AgentChangeSubscription {
      return deps.feed.whenChanged(id);
    },
    async awaitObserved(id, version) {
      const target = Number(version);
      const deadline = Date.now() + OBSERVE_TIMEOUT_MS;
      if (!stopped) await live(id);
      while (!stopped && Date.now() < deadline) {
        const seen = Number(cached.get(id)?.metadata?.resourceVersion);
        if (cached.has(id) && (!Number.isFinite(target) || seen >= target))
          return;
        const subscription = deps.feed.whenChanged(id);
        let timer: NodeJS.Timeout | undefined;
        const left = deadline - Date.now();
        await Promise.race([
          subscription.changed,
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, left);
          }),
        ]);
        clearTimeout(timer);
        subscription.cancel();
        if (!stopped) await live(id);
      }
    },
    snapshot,
    invalidate,
    async stop() {
      stopped = true;
      cached = new Map();
      fleetAt = 0;
      installedAt.clear();
      await stopFeed();
    },
  };
}
