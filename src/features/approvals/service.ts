import type { OrgRole } from "@/features/organizations/service";
import { canDecide, canReopen, canEditSettings } from "./permissions";
import {
  decisionSchema,
  invoiceIdSchema,
  orgIdSchema, reopenSchema,
  pageSchema,
  settingsSchema,
  SETTINGS_FIELDS,
  taskRefSchema,
  type DecisionInput,
  type SettingsField,
  type SettingsInput,
} from "./schema";
import type { TimelineEntry } from "./timeline";

type RepoError = { message?: string; detail?: string } | null;

export type TaskStatus = "pending" | "approved" | "rejected" | "expired";

export type QueueTask = {
  taskId: string;
  invoiceId: string;
  fileName: string;
  vendorName: string | null;
  totalMinor: number | null;
  currency: string | null;
  uploaderEmail: string | null;
  createdAt: string;
  dueAt: string;
  escalatedAt: string | null;
};

export type ApprovalTask = {
  id: string;
  invoiceId: string;
  /** The reading the approver is shown, or null when nothing could be read. */
  extractionId: string | null;
  status: TaskStatus;
  createdAt: string;
  dueAt: string;
  expiresAt: string;
  escalatedAt: string | null;
  /** Fixed words: why the rules sent it to a person. */
  reasons: string[];
  decision: { reason: string | null; decidedAt: string; selfApproved: boolean } | null;
};

export type ApprovalSettings = {
  enabled: boolean;
  maxMinor: number;
  currency: string;
  minConfidence: number;
  slaHours: number;
};

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. Reads throw on database errors. */
export interface ApprovalRepo {
  listTasks(orgId: string, page: number): Promise<{ rows: QueueTask[]; total: number }>;
  /** A task of this organization the caller can see, or null. */
  findTask(orgId: string, taskId: string): Promise<ApprovalTask | null>;
  /** `decide_approval`, as the signed-in person. A refusal is a stable code. */
  decide(input: DecisionInput): Promise<{ error: RepoError }>;
  getSettings(orgId: string): Promise<ApprovalSettings>;
  saveSettings(orgId: string, settings: SettingsInput): Promise<{ error: RepoError }>;
  /** `list_timeline`, oldest first. Empty for an invoice the caller cannot see. */
  listTimeline(invoiceId: string): Promise<TimelineEntry[]>;
  /** `request_reextraction`, as the signed-in person. `asked` is false when the same request is already waiting. */
  requestReading(invoiceId: string): Promise<{ asked: boolean; error: RepoError }>;
  /** `reopen_invoice`, as the signed-in person. */
  reopen(invoiceId: string, reason: string): Promise<{ error: RepoError }>;
}

type Deps = { repo: ApprovalRepo };

export const PAGE_SIZE = 25;
export type QueuePage = { rows: QueueTask[]; page: number; total: number; totalPages: number; clamped: boolean };

/** One page of the queue, earliest due first. A page past the end becomes the last one (`clamped`). */
export async function listQueue(input: { orgId: unknown; page: unknown }, { repo }: Deps): Promise<QueuePage> {
  const orgId = orgIdSchema.parse(input.orgId);
  let page = pageSchema.parse(input.page);
  let current = await repo.listTasks(orgId, page);
  let clamped = false;
  if (current.rows.length === 0 && page > 1) {
    // An empty page carries no total, so page 1 has to say how many there are.
    const first = await repo.listTasks(orgId, 1);
    page = Math.max(1, Math.ceil(first.total / PAGE_SIZE));
    current = page === 1 ? first : await repo.listTasks(orgId, page);
    clamped = true;
  }
  return { ...current, page, totalPages: Math.max(1, Math.ceil(current.total / PAGE_SIZE)), clamped };
}

/** One task, or null for an unknown id or another organization's. */
export async function getTask(input: { orgId: unknown; taskId: unknown }, { repo }: Deps): Promise<ApprovalTask | null> {
  const ref = taskRefSchema.safeParse(input);
  return ref.success ? repo.findTask(ref.data.orgId, ref.data.taskId) : null;
}

const DECISION_CODES = [
  "forbidden",
  "not_found",
  "stale_extraction",
  "own_invoice",
  "reason_required",
  "reason_too_long",
  "missing_total",
  "negative_total",
] as const;
export type DecisionFailure =
  | (typeof DECISION_CODES)[number]
  | "already_approved"
  | "already_rejected"
  | "already_expired"
  | "already_decided"
  | "invalid_input"
  | "unavailable";

export type DecisionResult = { ok: true; decision: "approved" | "rejected" } | { ok: false; reason: DecisionFailure };

function decisionFailure(error: NonNullable<RepoError>): DecisionFailure {
  const code = error.message ?? "";
  if (code === "already_decided") {
    // The detail is the task's status. Without one, two people pressed at the very same moment.
    const known = (["approved", "rejected", "expired"] as const).find((status) => status === error.detail);
    return known ? `already_${known}` : "already_decided";
  }
  if (code === "not_authenticated") return "forbidden";
  return DECISION_CODES.find((known) => known === code) ?? "unavailable";
}

/**
 * Records a person's decision (rules 8 to 12). The role is checked here and again by the database, which also checks
 * everything that can change while the page is open: the reading, the task, the person's membership. Never throws.
 */
export async function decide(input: Record<"orgId" | "taskId" | "extractionId" | "decision" | "reason", unknown>, role: OrgRole, { repo }: Deps): Promise<DecisionResult> {
  if (!canDecide(role)) return { ok: false, reason: "forbidden" };
  const parsed = decisionSchema.safeParse(input);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message;
    return { ok: false, reason: message === "reason_required" || message === "reason_too_long" ? message : "invalid_input" };
  }
  try {
    // The role above is the one in this organization, so the task has to be this organization's too.
    if (!(await repo.findTask(parsed.data.orgId, parsed.data.taskId))) return { ok: false, reason: "not_found" };
    const { error } = await repo.decide(parsed.data);
    return error ? { ok: false, reason: decisionFailure(error) } : { ok: true, decision: parsed.data.decision };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

/** Everything that happened to one invoice, oldest first (rule 19). */
export async function getTimeline(input: { invoiceId: unknown }, { repo }: Deps): Promise<TimelineEntry[]> {
  const invoiceId = invoiceIdSchema.safeParse(input.invoiceId);
  return invoiceId.success ? repo.listTimeline(invoiceId.data) : [];
}

const READING_CODES = ["not_found", "not_waiting", "run_in_progress", "invoice_run_limit", "daily_limit"] as const;
export type ReadingRequestFailure = (typeof READING_CODES)[number] | "invalid_input" | "forbidden" | "unavailable";
export type ReadingRequestResult = { ok: true; asked: boolean } | { ok: false; reason: ReadingRequestFailure };

/** Asks the workflow to read a waiting invoice again (rule 14). Any member may; the database checks it. Never throws. */
export async function requestReading(input: { invoiceId: unknown }, { repo }: Deps): Promise<ReadingRequestResult> {
  const invoiceId = invoiceIdSchema.safeParse(input.invoiceId);
  if (!invoiceId.success) return { ok: false, reason: "invalid_input" };
  try {
    const { asked, error } = await repo.requestReading(invoiceId.data);
    if (!error) return { ok: true, asked };
    if (error.message === "not_authenticated") return { ok: false, reason: "forbidden" };
    return { ok: false, reason: READING_CODES.find((known) => known === error.message) ?? "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

const REOPEN_CODES = ["not_found", "forbidden", "not_reopenable", "reason_required", "reason_too_long"] as const;
export type ReopenFailure = (typeof REOPEN_CODES)[number] | "invalid_input" | "unavailable";
export type ReopenResult = { ok: true } | { ok: false; reason: ReopenFailure };

/** Opens a finished invoice for one more decision (rule 13). The database checks who may. Never throws. */
export async function reopen(input: { invoiceId: unknown; reason: unknown }, role: OrgRole, { repo }: Deps): Promise<ReopenResult> {
  // Owners and admins at most. That a rejected invoice is the owner's alone is checked by the database, which knows the status.
  if (!canReopen({ role, status: "needs_attention", reopened: false })) return { ok: false, reason: "forbidden" };
  const parsed = reopenSchema.safeParse(input);
  if (!parsed.success) {
    const message = parsed.error.issues[0]?.message;
    return { ok: false, reason: message === "reason_required" || message === "reason_too_long" ? message : "invalid_input" };
  }
  try {
    const { error } = await repo.reopen(parsed.data.invoiceId, parsed.data.reason);
    if (!error) return { ok: true };
    if (error.message === "not_authenticated") return { ok: false, reason: "forbidden" };
    return { ok: false, reason: REOPEN_CODES.find((known) => known === error.message) ?? "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

export async function getSettings(input: { orgId: unknown }, { repo }: Deps): Promise<ApprovalSettings> {
  return repo.getSettings(orgIdSchema.parse(input.orgId));
}

export type SettingsResult =
  | { ok: true }
  | { ok: false; reason: "forbidden" | "unavailable" }
  | { ok: false; reason: "invalid"; fields: Partial<Record<SettingsField, string>> };

/** Saves the approval settings (rule 4): owners and admins only, here and in the database. Never throws. */
export async function saveSettings(input: { orgId: unknown; form: unknown }, role: OrgRole, { repo }: Deps): Promise<SettingsResult> {
  if (!canEditSettings(role)) return { ok: false, reason: "forbidden" };
  const orgId = orgIdSchema.safeParse(input.orgId);
  const parsed = settingsSchema.safeParse(input.form);
  if (!orgId.success || !parsed.success) {
    const fields: Partial<Record<SettingsField, string>> = {};
    for (const issue of parsed.error?.issues ?? []) {
      const field = SETTINGS_FIELDS.find((name) => name === issue.path[0]);
      if (field) fields[field] ??= issue.message;
    }
    return { ok: false, reason: "invalid", fields };
  }
  try {
    const { error } = await repo.saveSettings(orgId.data, parsed.data);
    if (!error) return { ok: true };
    return { ok: false, reason: error.message === "forbidden" || error.message === "not_authenticated" ? "forbidden" : "unavailable" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
