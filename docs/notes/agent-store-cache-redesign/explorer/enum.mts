// Exhaustive interleaving explorer for the agent-store cache (round 4).
// Drives the real cache.ts (copied with stubbed reads) through every ordering of:
// commits, notifications (in commit order, buffered during a feed refresh),
// get/list/refresh calls, and each DB read's snapshot point and completion.
import { hooks } from "./stub.ts";
const { createControlAgentStateCache } = await import("./" + (process.env.IMPL ?? "cache-at-7cfa1fcf5.ts"));

type Kind = "update" | "delete" | "create";
type Init = "present" | "absent" | "nofleet-present" | "nofleet-absent";
type Actor = "get" | "list" | "refresh";
type Scenario = { init: Init; commits: Kind[]; actors: Actor[] };

const drain = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

type Op = { kind: "fleet" | "one"; id?: string; snap?: number; resolve: (v: unknown) => void; done?: boolean; n: number };

async function run(sc: Scenario, choose: (enabled: string[]) => number, trace: string[]) {
  // DB history: states[k] is x's version (k when committed present) or null.
  const states: (number | null)[] = [sc.init.endsWith("present") ? 0 : null];
  let committed = 0; // number of commits applied
  let notified = 0; // number of notifications delivered to the cache
  let pendingNotify = 0; // notifications sent but buffered by a refresh
  let refreshing = 0;
  const ops: Op[] = [];
  let opN = 0;
  hooks.read = (kind, id) =>
    new Promise((resolve) => ops.push({ kind, id, resolve, n: opN++ }));
  const rowsAt = (k: number) => (states[k] === null ? [] : [{ agent: { id: "x" }, v: states[k] }]);
  const announced: { kind: string; v: number | null; t: number; m: number }[] = [];
  const violations: string[] = [];
  let step = 0;
  const cache = createControlAgentStateCache({
    db: { transaction: (fn: any) => fn({}) } as never,
    feed: { start: () => new Promise(() => {}), stop: async () => {}, whenChanged: () => ({ changed: new Promise(() => {}), cancel() {} }) } as never,
    observe: (kind, obj: any) => announced.push({ kind, v: obj.spec.v, t: step, m: notified }),
    log: () => {},
  });
  const resolveOp = (op: Op) => {
    if (op.snap === undefined) op.snap = committed;
    op.done = true;
    const r = rowsAt(op.snap);
    op.resolve(op.kind === "fleet" ? r : (r[0] ?? null));
  };
  const deliver = () => {
    notified++;
    cache.invalidate("x");
  };
  // initial fleet read
  if (!sc.init.startsWith("nofleet")) {
    const p = cache.snapshot();
    await drain();
    resolveOp(ops.find((o) => !o.done)!);
    await p;
    announced.length = 0;
  }
  const check = (what: string, m: number, answer: number | null | "throw", started: number) => {
    if (answer === "throw") return;
    if (process.env.SCRIPT) console.log(`  ${what} (m=${m}) -> ${answer === null ? "absent" : "v" + answer}`);
    // valid iff it matches a state k with m <= k <= committed
    let ok = false;
    for (let k = m; k <= committed; k++) if (states[k] === answer) ok = true;
    if (!ok)
      violations.push(`${what} started@${started} answered ${answer === null ? "absent" : "v" + answer} but notification of commit ${m} preceded it (states ${JSON.stringify(states)})`);
  };
  const calls: Promise<void>[] = [];
  const started = new Set<number>();
  const startActor = (i: number) => {
    const a = sc.actors[i];
    const m = notified;
    const s = step;
    if (a === "get")
      calls.push(cache.get("x").then((o: any) => check(`get#${i}`, m, o ? o.spec.v : null, s)));
    else if (a === "list")
      calls.push(
        cache.list().then(
          (l: any[]) => {
            const o = l.find((x) => x.metadata.name === "x");
            check(`list#${i}`, m, o ? o.spec.v : null, s);
          },
          (e: Error) => trace.push(`list#${i} threw: ${e.message.slice(0, 40)}`),
        ),
      );
    else {
      refreshing++;
      calls.push(
        cache.snapshot().finally(() => {
          refreshing--;
          if (refreshing === 0) while (pendingNotify > 0) { pendingNotify--; deliver(); }
        }),
      );
    }
  };
  for (;;) {
    await drain();
    const enabled: string[] = [];
    if (committed < sc.commits.length) enabled.push("commit");
    if (notified + pendingNotify < committed) enabled.push("notify");
    sc.actors.forEach((_, i) => { if (!started.has(i)) enabled.push(`start${i}`); });
    for (const op of ops) if (!op.done) { if (op.snap === undefined) enabled.push(`snap${op.n}`); enabled.push(`end${op.n}`); }
    if (enabled.length === 0) break;
    const act = enabled[choose(enabled)];
    trace.push(act);
    step++;
    if (act === "commit") {
      const k = sc.commits[committed];
      committed++;
      states.push(k === "delete" ? null : committed);
    } else if (act === "notify") {
      if (refreshing > 0) pendingNotify++;
      else deliver();
    } else if (act.startsWith("start")) {
      const i = Number(act.slice(5));
      started.add(i);
      startActor(i);
    } else if (act.startsWith("snap")) {
      ops.find((o) => o.n === Number(act.slice(4)))!.snap = committed;
    } else {
      resolveOp(ops.find((o) => o.n === Number(act.slice(3)))!);
    }
  }
  await Promise.all(calls);
  // Final: everything notified; a list and a get must answer the DB.
  const auto = async <T,>(p: Promise<T>) => {
    for (;;) {
      await drain();
      const op = ops.find((o) => !o.done);
      if (!op) return p;
      resolveOp(op);
    }
  };
  const fm = notified;
  const fl: any[] = await auto(cache.list());
  const fo = fl.find((o) => o.metadata.name === "x");
  check("final list", fm, fo ? fo.spec.v : null, step);
  const fg: any = await auto(cache.get("x"));
  check("final get", fm, fg ? fg.spec.v : null, step);
  // Announcements: replay as a watcher would see them.
  let seen: number | null = sc.init === "present" ? 0 : null;
  let maxV = sc.init === "present" ? 0 : -1;
  for (const a of announced) {
    if (a.kind === "add" && seen !== null) violations.push(`announce add v${a.v} while watcher holds v${seen}`);
    if (a.kind === "update" && seen === null) violations.push(`announce update v${a.v} while watcher holds nothing`);
    if (a.kind === "delete" && seen === null) violations.push(`announce delete while watcher holds nothing`);
    if (a.kind !== "delete") {
      if (a.v! < maxV) violations.push(`announce ${a.kind} v${a.v} after v${maxV} (rollback; ${a.m >= maxV ? "notification of v" + maxV + " already delivered" : "unordered by notification"})`);
      if (a.kind === "update" && a.v === seen) violations.push(`duplicate update v${a.v}`);
      seen = a.v; maxV = Math.max(maxV, a.v!);
    } else {
      // delete announced: is x actually absent in some state >= the newest present version announced?
      if (!states.some((s, k) => s === null && k > maxV)) violations.push(`announce delete but x was never deleted after v${maxV}`);
      seen = null;
    }
  }
  const truth = states[committed];
  if (seen !== truth) violations.push(`watcher ends with ${seen} but DB holds ${truth}`);
  const st = (globalThis as any).__state();
  if (st.installedAt + st.invalidatedAt > 1) violations.push(`bookkeeping after quiescence: ${JSON.stringify(st)}`);
  await cache.stop();
  return violations;
}

if (process.env.SCRIPT) {
  const { sc, actions } = JSON.parse(process.env.SCRIPT);
  let i = 0;
  const trace: string[] = [];
  const v = await run(sc, (enabled) => {
    const want = actions[i++];
    if (want === undefined) return 0;
    const j = enabled.indexOf(want);
    if (j < 0) throw new Error(`step ${i - 1}: ${want} not enabled in ${enabled}`);
    return j;
  }, trace);
  console.log(trace.join(" "));
  console.log(v.length ? v.join("\n") : "no violation");
  process.exit(0);
}
const scenarios: Scenario[] = [];
const commitSets: Record<string, Kind[][]> = {
  present: [[], ["update"], ["delete"], ["update", "update"], ["update", "delete"], ["delete", "create"], ["update", "update", "update"], ["delete", "create", "update"], ["update", "delete", "create"]],
  absent: [[], ["create"], ["create", "update"], ["create", "delete"], ["create", "update", "update"], ["create", "delete", "create"]],
};
const actorSets: Actor[][] = [
  ["get", "list"], ["list", "get"], ["get", "get", "list"], ["get", "list", "list"],
  ["list", "list"], ["get", "list", "refresh"], ["refresh", "get", "list"], ["get", "refresh", "list"],
];
for (const init of ["present", "absent", "nofleet-present", "nofleet-absent"] as Init[])
  for (const commits of commitSets[init.endsWith("present") ? "present" : "absent"])
    for (const actors of actorSets) {
      if (init.startsWith("nofleet") && !actors.includes("refresh")) continue;
      scenarios.push({ init, commits, actors });
    }

const LIMIT = Number(process.env.LIMIT ?? 200000);
const found = new Map<string, { sc: Scenario; trace: string[] }>();
let total = 0;
for (const sc of scenarios) {
  // DFS over choice sequences by replay.
  if (process.env.SAMPLES) {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let r = 0; r < Number(process.env.SAMPLES); r++) {
      const trace: string[] = [];
      const v = await run(sc, (e) => Math.floor(rnd() * e.length), trace);
      total++;
      for (const x of v) {
        const key = x.replace(/started@\d+/, "").replace(/\(states.*$/, "").replace(/v\d/g, "v#").replace(/commit \d/, "commit #");
        const prev = found.get(key);
        if (!prev || trace.length < prev.trace.length) found.set(key, { sc, trace });
      }
    }
    console.error("done", JSON.stringify(sc));
    continue;
  }
  const stack: number[][] = [[]];
  let runs = 0;
  while (stack.length && runs < LIMIT) {
    const prefix = stack.pop()!;
    const taken: { n: number }[] = [];
    let depth = 0;
    const trace: string[] = [];
    const v = await run(sc, (enabled) => {
      const c = depth < prefix.length ? prefix[depth] : 0;
      if (depth >= prefix.length) for (let alt = enabled.length - 1; alt > 0; alt--) stack.push([...prefix, ...taken.slice(prefix.length).map((t) => t.n), alt]);
      taken.push({ n: c });
      depth++;
      return c;
    }, trace);
    runs++;
    for (const x of v) {
      const key = x.replace(/started@\d+/, "").replace(/\(states.*$/, "");
      const prev = found.get(key);
      if (!prev || trace.length < prev.trace.length) found.set(key, { sc, trace });
    }
  }
  total += runs;
  if (runs >= LIMIT) console.log("LIMIT hit", JSON.stringify(sc));
}
console.log("runs", total, "scenarios", scenarios.length);
for (const [k, { sc, trace }] of found) console.log(`\n* ${k}\n  ${JSON.stringify(sc)}\n  ${trace.join(" ")}`);
