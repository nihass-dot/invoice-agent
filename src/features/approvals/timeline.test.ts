import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ruleReason } from "./messages";
import { describeEntry, EVENT_TITLES, type TimelineEntry } from "./timeline";

const entry = (event: string, over: Partial<TimelineEntry> = {}): TimelineEntry => ({
  id: 1,
  run: 1,
  event,
  actorType: "workflow",
  actorEmail: null,
  detail: {},
  note: null,
  at: "2026-12-31T10:00:00Z",
  ...over,
});
const say = (event: string, detail: unknown = {}, over: Partial<TimelineEntry> = {}) => describeEntry(entry(event, { detail, ...over }));

describe("describeEntry", () => {
  it("has its own words for exactly the events the database can record", () => {
    const sql = readFileSync("supabase/migrations/20261230110000_approvals.sql", "utf8");
    const list = /event text not null check \(event in \(([^)]*)\)/.exec(sql)![1];
    const events = [...list.matchAll(/'([a-z_]+)'/g)].map((match) => match[1]);
    expect(events).toHaveLength(20);
    expect(Object.keys(EVENT_TITLES).sort()).toEqual(events.sort());
    expect(new Set(Object.values(EVENT_TITLES)).size).toBe(20);
    for (const event of events) {
      const { title, lines } = say(event);
      expect(title).toBe(EVENT_TITLES[event]);
      expect([title, ...lines].join(" ")).not.toContain("_");
    }
  });

  it("says who or what did it", () => {
    const who = (actorType: string, over: Partial<TimelineEntry> = {}) => describeEntry(entry("run_queued", { actorType, ...over })).who;
    expect(who("user", { actorEmail: "ann@example.com" })).toBe("ann@example.com");
    expect(who("user")).toBe("A former member");
    expect(who("workflow")).toBe("Workflow");
    expect(who("rules", { detail: { rules_version: "rules.v1" } })).toBe("Automatic rules (rules.v1)");
    expect(who("rules")).toBe("Automatic rules");
    expect(who("system")).toBe("System");
    expect(who("<b>root</b>")).toBe("System");
  });

  it("explains what the rules decided", () => {
    expect(say("rules_decided", { decision: "auto_approve", reasons: [] })).toMatchObject({ title: "Approved automatically by the rules", lines: [] });
    expect(say("rules_decided", { decision: "needs_human", reasons: ["auto_disabled", "above_limit"] })).toMatchObject({
      title: "The rules sent it to a person",
      lines: [ruleReason("auto_disabled"), ruleReason("above_limit")],
    });
  });

  it("shows a person's decision, their words, and an owner approving their own upload", () => {
    expect(say("decision_made", { decision: "approved", self_approved: false })).toMatchObject({ title: "Approved", lines: [] });
    expect(say("decision_made", { decision: "approved", self_approved: true }).lines).toEqual(["The owner who uploaded this invoice approved it."]);
    expect(say("decision_made", { decision: "rejected" }, { note: "<b>Wrong</b> amount" })).toMatchObject({
      title: "Rejected",
      lines: ["Reason: <b>Wrong</b> amount"],
    });
  });

  it("tells the endings apart, and labels an automatic one", () => {
    const title = (outcome: string) => say("run_finished", { outcome }).title;
    expect(title("approved_auto")).toBe("Finished: approved automatically");
    expect(title("approved")).toBe("Finished: approved");
    expect(title("rejected")).toBe("Finished: rejected");
    expect(title("expired")).toBe("Needs attention: nobody decided in time");
    expect(say("run_failed", { outcome: "failed", reason: "finalize_failed" }).lines).toEqual(["The invoice was approved, but the last step failed."]);
    expect(say("run_failed", { outcome: "failed", reason: "internal_error" }).lines).toEqual(["Something went wrong on our side."]);
  });

  it("gives each reading failure its reason, and says that the books are simulated", () => {
    const codes = ["run_in_progress", "invoice_run_limit", "daily_limit", "file_mismatch", "file_refused", "provider_unavailable", "provider_quota", "invalid_answer", "timed_out", "internal_error"];
    expect(new Set(codes.map((code) => say("extraction_failed", { code }).lines[0])).size).toBe(codes.length);
    for (const event of ["ledger_hold", "ledger_post", "ledger_release"]) expect(say(event).lines).toEqual(["The books are simulated: no real money moves."]);
  });

  it("never shows a stored word it does not know, nor a note outside a decision or a reopening", () => {
    const bad = "<img src=x>";
    const detail = { decision: bad, outcome: bad, reason: bad, code: bad, rules_version: `rules.v1${bad}`, reasons: [bad, "constructor"] };
    for (const event of [...Object.keys(EVENT_TITLES), bad, "constructor"]) {
      const said = describeEntry(entry(event, { actorType: "rules", detail, note: event === "decision_made" || event === "reopened" ? null : bad }));
      expect(typeof said.title).toBe("string");
      expect(JSON.stringify(said)).not.toMatch(/img|constructor/);
    }
  });

  it("shows why an invoice was opened again", () => {
    expect(describeEntry(entry("reopened", { note: "Wrong click" })).lines).toEqual(["Reason: Wrong click"]);
    expect(describeEntry(entry("reopened", { note: null })).lines).toEqual([]);
  });

  it("still shows an entry whose detail has the wrong shape, and keeps the facts that are right", () => {
    for (const detail of [null, "text", 5, [], { reasons: "x", self_approved: "yes", decision: 7 }]) {
      expect(say("decision_made", detail)).toEqual({ title: "A person decided", lines: [], who: "Workflow" });
    }
    expect(say("rules_decided", { decision: "needs_human", reasons: [1] })).toMatchObject({ title: "The rules sent it to a person", lines: [] });
  });
});
