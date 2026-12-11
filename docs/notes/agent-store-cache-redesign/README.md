# Agent store cache redesign: notes and an ordering explorer

Not merged. This branch (`dam_integration-35`) attempted the cache limits listed in [the cutover page](../agent-store-cutover.md) ("Known limits before a production switch"), for s-and-p-team/dam#35, items 1 and 5. Upstream parked the redesign until the Postgres switch (dam-agents/dam#7206), and dam-agents/dam#7251 requires those limits closed before production switches. The branch is kept as a starting point for that work.

## What the branch's `cache.ts` does

- Reads take tickets from one counter, and so do invalidations.
- An older read never overwrites what a newer read installed.
- A list joins an in-flight whole-fleet read only if it started after the last invalidation.
- A failed shared read rejects only the callers that joined it.
- A read a change overtook is stored, with the changed ids left stale. A list throws until a whole-fleet read is stored.
- When a whole-fleet read's view of an id differs from what a direct read installed since the last whole-fleet read, it is a dispute, recorded as an invalidation so that only a later read settles it.

## The review rounds' findings

Each round found an ordering the previous fix got wrong. Any redesign should be tested against all of them.

1. A whole-fleet read with a later ticket but an older DB snapshot (tickets are taken in JS, snapshots at the first query) announced a spurious delete for an Agent a direct read had just installed. Also, `get` answered from a direct-read entry before any whole-fleet read was stored.
2. A dispute was settled by a second whole-fleet read that had started before it, which dropped the Agent. The mirror case: a whole-fleet read put back an older value, or a deleted Agent, over a direct read's install.
3. A dispute was raised against a whole-fleet read that was clearly newer, because the id had been invalidated between the direct install and the whole-fleet read's start. A list then answered an older version, missed a new Agent, or kept a deleted one.
4. Still open at 7cfa1fcf5. `invalidatedAt` keeps only the latest invalidation per id, so a notification during the whole-fleet read overwrites the one that proved the read newer, and the dispute picks the older view (finding 1 of round 4). Also, a deleted-then-recreated Agent can be listed in its pre-delete version (finding 2). `explorer/fix2.ts` addresses both, checked only against the hand-built repros and random sampling, not exhaustively.

Still open in general: announcements to `observe` can arrive out of order when a direct read's ticket and snapshot invert (no `list`/`get` answer is wrong). The reconnect limit in `feed.ts` is not touched.

## The explorer

`explorer/` holds a model checker for one Agent id. It drives the cache with stubbed reads through every interleaving of commits (create, update, delete), notifications, and direct and whole-fleet read starts, snapshots and ends. It checks each `list`/`get` answer against what the notifications before it require.

- `enum.mts`: the explorer. It runs a depth-first search by default, samples with `SAMPLES=N`, replays a script with `SCRIPT='{...}'`, and picks the cache with `IMPL=fix.ts|fix2.ts` (default `cache-at-7cfa1fcf5.ts`).
- `stub.ts`: the stubbed DB reads.
- `cache-at-7cfa1fcf5.ts`: this branch's cache, wired to the stubs.
- `fix.ts`, `fix2.ts`: round 4's two candidate fixes.

Run it from `packages/api-server`:

```sh
node_modules/.bin/tsx ../../docs/notes/agent-store-cache-redesign/explorer/enum.mts
SCRIPT='{"sc":{"init":"present","commits":["update","update","update"],"actors":["get","list"]},"actions":["commit","notify","start0","end1","commit","notify","start1","snap2","commit","notify","end2"]}' \
  node_modules/.bin/tsx ../../docs/notes/agent-store-cache-redesign/explorer/enum.mts
```

The depth-first search caps runs per scenario, and round 4's bug needs three commits, so a redesign should turn this into an exhaustive test over a bounded model, rather than rely on sampling.
