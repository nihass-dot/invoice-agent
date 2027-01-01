// Spec 004 rule 19: what one timeline entry says, in plain words. Pure. Stored words are only ever looked up here, never
// shown; the one free text is the reason a person typed with their decision.
import { z } from "zod";
import { FIELD_LABELS } from "../extractions/format";
import { ruleReason } from "./messages";

export type TimelineEntry = {
  id: number;
  /** 1 for the first run of an invoice, 2 after it was opened again. */
  run: number;
  event: string;
  actorType: string;
  actorEmail: string | null;
  detail: unknown;
  /** The reason a person typed with their decision. */
  note: string | null;
  at: string;
};

const word = z.string().optional().catch(undefined);
/** A fact that is missing or has the wrong shape is left out; the entry itself is still shown. */
const detailSchema = z
  .object({
    decision: word,
    outcome: word,
    reason: word,
    code: word,
    rules_version: word,
    reasons: z.array(z.string()).catch([]).default([]),
    fields: z.array(z.string()).catch([]).default([]),
    extraction_id: word,
    self_approved: z.boolean().catch(false).default(false),
  })
  .catch({ reasons: [], fields: [], self_approved: false });

const NO_MONEY = "The books are simulated: no real money moves.";

/** One title for every event the database can record (`audit_log.event`). */
export const EVENT_TITLES: Record<string, string> = {
  run_queued: "Sent for approval",
  run_started: "Approval started",
  extraction_started: "Reading started",
  extraction_finished: "Reading finished",
  extraction_failed: "The invoice could not be read",
  rules_decided: "The rules were checked",
  task_created: "Waiting for a person to decide",
  due_soon: "Half of the time to decide has passed",
  overdue: "Overdue: nobody has decided yet",
  expired: "The time to decide ran out",
  decision_made: "A person decided",
  values_corrected: "A person corrected the details",
  reextraction_requested: "Another reading was asked for",
  reopened: "Opened again for a new decision",
  ledger_hold: "Amount reserved",
  ledger_post: "Amount posted as approved",
  ledger_release: "Amount released",
  compensation: "An earlier step was undone",
  run_finished: "Approval finished",
  run_failed: "Needs attention: the approval could not be completed",
  timeline_truncated: "More happened, but this timeline is full",
};

const READING_FAILURES: Record<string, string> = {
  run_in_progress: "Another reading was still running.",
  invoice_run_limit: "It had already been read three times.",
  daily_limit: "The organization had used its 50 readings for the day.",
  file_mismatch: "The stored file is not what was uploaded.",
  file_refused: "The file may be encrypted, damaged, too large, or have too many pages.",
  provider_unavailable: "The reading service was not available.",
  provider_quota: "The reading service had reached its limit.",
  invalid_answer: "The reading service gave an answer that could not be used.",
  timed_out: "Reading took too long and was stopped.",
};

const OUTCOMES: Record<string, string> = {
  approved_auto: "Finished: approved automatically",
  approved: "Finished: approved",
  rejected: "Finished: rejected",
  expired: "Needs attention: nobody decided in time",
};

const FAILURES: Record<string, string> = {
  finalize_failed: "The invoice was approved, but the last step failed.",
};

const lookUp = (words: Record<string, string>, key: string | undefined, otherwise: string) =>
  key !== undefined && Object.hasOwn(words, key) ? words[key] : otherwise;

function whoDid(entry: TimelineEntry, version: string | undefined): string {
  if (entry.actorType === "user") return entry.actorEmail ?? "A former member";
  if (entry.actorType === "workflow") return "Workflow";
  if (entry.actorType !== "rules") return "System";
  return version && /^rules\.v\d+$/.test(version) ? `Automatic rules (${version})` : "Automatic rules";
}

/** Who made a correction, from its line on the timeline. Null when the timeline was full by then. */
export function correctedBy(entries: TimelineEntry[], extractionId: string): string | null {
  const entry = entries.find(({ event, detail }) => event === "values_corrected" && detailSchema.parse(detail).extraction_id === extractionId);
  return entry ? whoDid(entry, undefined) : null;
}

/** What happened, any details worth a line each, and who or what did it. Never throws. */
export function describeEntry(entry: TimelineEntry): { title: string; lines: string[]; who: string } {
  const facts = detailSchema.parse(entry.detail);
  let title = lookUp(EVENT_TITLES, entry.event, "Another step was recorded");
  let lines: string[] = [];

  switch (entry.event) {
    case "extraction_failed":
      lines = [lookUp(READING_FAILURES, facts.code, "Something went wrong while reading it.")];
      break;
    case "rules_decided":
      if (facts.decision === "auto_approve") title = "Approved automatically by the rules";
      if (facts.decision === "needs_human") title = "The rules sent it to a person";
      lines = [...new Set(facts.reasons.map(ruleReason))];
      break;
    case "decision_made":
      if (facts.decision === "approved") title = "Approved";
      if (facts.decision === "rejected") title = "Rejected";
      if (facts.self_approved) lines.push("The owner who uploaded this invoice approved it.");
      if (entry.note) lines.push(`Reason: ${entry.note}`);
      break;
    case "values_corrected": {
      const changed = facts.fields.filter((name) => Object.hasOwn(FIELD_LABELS, name));
      if (changed.length > 0) lines = [`Changed: ${changed.map((name) => FIELD_LABELS[name as keyof typeof FIELD_LABELS]).join(", ")}`];
      break;
    }
    case "ledger_hold":
    case "ledger_post":
    case "ledger_release":
      lines = [NO_MONEY];
      break;
    case "reopened":
      if (entry.note) lines = [`Reason: ${entry.note}`];
      break;
    case "run_finished":
      title = lookUp(OUTCOMES, facts.outcome, title);
      break;
    case "run_failed":
      lines = [lookUp(FAILURES, facts.reason, "Something went wrong on our side.")];
      break;
  }
  return { title, lines, who: whoDid(entry, facts.rules_version) };
}
