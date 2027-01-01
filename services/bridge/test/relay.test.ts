import { describe, expect, it, vi } from "vitest";
import type { Engine } from "../src/engine.ts";
import { StepError } from "../src/errors.ts";
import { relayOnce, runRelay } from "../src/relay.ts";
import { fakeDb, fakeEngine, fakeOutbox, ORG, uuid, work } from "./helpers.ts";

const DECISION = uuid(50);
const signals = (n: number) => [
  work(n, { outbox_id: uuid(150 + n), kind: "signal_decision", decision_id: DECISION }),
  work(n, { outbox_id: uuid(160 + n), kind: "re_extract" }),
];

describe("one round", () => {
  it("starts a workflow with ids only, then marks the work delivered", async () => {
    const outbox = fakeOutbox([work(1)]);
    const { engine, workflows } = fakeEngine();
    expect(await relayOnce({ db: outbox.db, engine })).toEqual({ claimed: 1, delivered: 1, failed: 0 });
    expect([...workflows]).toEqual([["approve-invoice:1", { input: { runId: uuid(201), orgId: ORG, invoiceId: uuid(301) }, signals: [] }]]);
    expect(outbox.calls.map((call) => call.name)).toEqual(["wf_claim_outbox", "wf_mark_delivered"]);
    expect(outbox.state[0]!.done).toBe(true);
    expect(await relayOnce({ db: outbox.db, engine })).toEqual({ claimed: 0, delivered: 0, failed: 0 });
  });

  it("passes on a decision and a repeat request with an id to recognise them by", async () => {
    const outbox = fakeOutbox(signals(1));
    const { engine, workflows } = fakeEngine();
    await engine.start("approve-invoice:1", { runId: uuid(201), orgId: ORG, invoiceId: uuid(301) });
    await relayOnce({ db: outbox.db, engine });
    expect(workflows.get("approve-invoice:1")!.signals).toEqual([
      { name: "decision", decisionId: DECISION },
      { name: "re_extract", requestId: uuid(161) },
    ]);
  });

  it("delivers again after a crash between delivery and mark, and nothing starts twice", async () => {
    const outbox = fakeOutbox([work(1), ...signals(1)]);
    const { engine, workflows } = fakeEngine();
    const start = vi.spyOn(engine, "start");
    for (let i = 0; i < 3; i++) outbox.failNextMark();
    expect(await relayOnce({ db: outbox.db, engine })).toEqual({ claimed: 3, delivered: 0, failed: 3 });
    expect((await relayOnce({ db: outbox.db, engine })).claimed).toBe(0); // still lent out
    outbox.clock.now = 61;
    expect(await relayOnce({ db: outbox.db, engine })).toEqual({ claimed: 3, delivered: 3, failed: 0 });
    expect(start).toHaveBeenCalledTimes(2);
    expect(workflows.size).toBe(1);
    const sent = workflows.get("approve-invoice:1")!.signals;
    expect(sent.slice(2)).toEqual(sent.slice(0, 2)); // the same ids, so the workflow can tell
  });

  it("never marks what was not delivered", async () => {
    const outbox = fakeOutbox([work(1), ...signals(2), work(3, { kind: "signal_decision" })]);
    const { engine } = fakeEngine();
    const broken: Engine = { ...engine, start: () => Promise.reject(new Error("connect ECONNREFUSED 10.0.0.1")) };
    expect(await relayOnce({ db: outbox.db, engine: broken })).toEqual({ claimed: 4, delivered: 0, failed: 4 });
    expect(outbox.state.map((s) => [s.done, s.error])).toEqual([
      [false, "engine_unavailable"], [false, "no_workflow"], [false, "no_workflow"], [false, "invalid_work"],
    ]);
  });

  it("does not let one piece of work hold up the others", async () => {
    const outbox = fakeOutbox([work(1), work(2)]);
    const { engine, workflows } = fakeEngine();
    const slow: Engine = { ...engine, start: (id, input) => (id.endsWith(":1") ? new Promise(() => {}) : engine.start(id, input)) };
    expect(await relayOnce({ db: outbox.db, engine: slow, deliveryTimeoutMs: 20 })).toEqual({ claimed: 2, delivered: 1, failed: 1 });
    expect(workflows.has("approve-invoice:2")).toBe(true);
    expect(outbox.state[0]).toMatchObject({ done: false, error: "engine_timeout" });
  });
});

describe("the loop", () => {
  it("says it is healthy after a good round only: not when the database is away, nor when delivery fails", async () => {
    const stop = new AbortController();
    const rounds = [() => [], () => { throw new StepError("unavailable", true); }, () => [work(1)]];
    const { db } = fakeDb({
      wf_claim_outbox: () => {
        const claim = rounds.shift()!;
        if (rounds.length === 0) stop.abort();
        return claim();
      },
      wf_mark_delivered: () => undefined,
    });
    const engine = { ...fakeEngine().engine, start: async () => Promise.reject(new Error("away")) };
    const healthy = vi.fn();
    await runRelay({ db, engine, pollMs: 1000, signal: stop.signal, pause: async () => {}, healthy });
    expect(healthy).toHaveBeenCalledTimes(1);
  });

  it("is not healthy when the engine is away, also with nothing to deliver", async () => {
    const stop = new AbortController();
    const { db } = fakeDb({ wf_claim_outbox: () => (stop.abort(), []) });
    const engine = { ...fakeEngine().engine, ping: () => Promise.reject(new Error("away")) };
    const [alive, healthy] = [vi.fn(), vi.fn()];
    await runRelay({ db, engine, pollMs: 1, signal: stop.signal, alive, healthy });
    expect([alive.mock.calls.length, healthy.mock.calls.length]).toEqual([1, 0]);
  });

  const loop = async (claims: (() => unknown)[], batch = 2) => {
    const stop = new AbortController();
    const pauses: number[] = [];
    const next = [...claims];
    const { db, names } = fakeDb({
      wf_claim_outbox: () => {
        const claim = next.shift()!;
        if (next.length === 0) stop.abort();
        return claim();
      },
      wf_mark_delivered: () => undefined,
    });
    await runRelay({ db, engine: fakeEngine().engine, batch, pollMs: 1000, signal: stop.signal, pause: async (ms) => void pauses.push(ms) });
    return { pauses, names: names() };
  };
  const away = () => {
    throw new StepError("unavailable", true);
  };

  it("goes on at once while there is more, and rests when there is not", async () => {
    expect((await loop([() => [work(1), work(2)], () => [work(3)], () => []])).pauses).toEqual([1000, 1000]);
  });

  it("waits longer each time the database is away, at most a minute, and recovers", async () => {
    expect((await loop([away, away, away, () => [], away])).pauses).toEqual([2000, 4000, 8000, 1000, 2000]);
    expect(Math.max(...(await loop(Array(12).fill(away))).pauses)).toBe(60_000);
  });

  it("stops when it is told to, also in the middle of a rest", async () => {
    const stop = new AbortController();
    const { db, names } = fakeDb({ wf_claim_outbox: () => [] });
    const running = runRelay({ db, engine: fakeEngine().engine, pollMs: 60_000, signal: stop.signal });
    await new Promise((resolve) => setTimeout(resolve, 20));
    stop.abort();
    await running;
    expect(names()).toEqual(["wf_claim_outbox"]);
  });
});
