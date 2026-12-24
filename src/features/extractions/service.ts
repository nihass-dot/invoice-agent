import { agentAnswerSchema, invoiceIdSchema, runInputSchema, storedErrorCodeSchema, type AgentAnswer, type StoredErrorCode } from "./schema";

type RepoError = { message?: string } | null;

/** What `start_extraction` hands back for a new `running` row. */
export type StartedRun = {
  runId: string;
  orgId: string;
  sha256: string;
  contentType: string;
  sizeBytes: number;
  /** Where the invoice's file is stored (`orgId/invoiceId`). */
  path: string;
};

export type StartResult =
  | { ok: true; run: StartedRun }
  /** `runningId`: on `run_in_progress`, the run that is still going (named by the database), when it is a valid id. */
  | { ok: false; code: string; runningId?: string };

/** What the service needs from the data layer. Implemented in repo.ts, faked in tests. */
export interface ExtractionRepo {
  /** `start_extraction`: checks membership and every limit, creates the `running` row. A refusal is a stable code. */
  start(invoiceId: string): Promise<StartResult>;
  /** The invoice's file, read with the caller's own session (storage lets only members read it), or null. */
  download(path: string): Promise<Uint8Array | null>;
  /** `record_extraction`: stores the validated answer. Failure is a stable code in the error message. */
  record(runId: string, answer: AgentAnswer): Promise<{ error: RepoError }>;
  /** `fail_extraction`: ends the run as `failed` with one of the fixed codes. */
  fail(runId: string, code: StoredErrorCode, detail: string): Promise<{ error: RepoError }>;
  /** Asks the auth server to check (and if needed renew) the caller's session. Never throws. Optional in fakes. */
  refreshSession?(): Promise<void>;
}

export type AgentCall = {
  bytes: Uint8Array;
  sha256: string;
  contentType: string;
  /** Echoed by the agent, and useful to find one run in its logs: the run's id. */
  requestId: string;
};

/** The agent's answer, not yet trusted: `body` is parsed JSON of unknown shape. */
export type AgentResult = { ok: true; body: unknown } | { ok: false; code: string };

/** One function, so spec 004 can move the call into a workflow step without changing anything else (ADR 0005). */
export interface AgentClient {
  extract(call: AgentCall): Promise<AgentResult>;
  /** False when no agent is configured: the run is refused up front, before any row is created or counted. */
  readonly configured?: boolean;
}

export type ExtractionFailure =
  | "invalid_input"
  | "forbidden"
  | "not_found"
  | "run_in_progress"
  | "too_many_running"
  | "invoice_run_limit"
  | "daily_limit"
  | StoredErrorCode;

export type ExtractionOutcome = "succeeded" | "needs_review";

export type ExtractionResult =
  | { ok: true; runId: string; outcome: ExtractionOutcome }
  /** `runId` is set when a run row exists, so the person can find it in the history. */
  | { ok: false; reason: ExtractionFailure; runId?: string };

/** Refusals of `start_extraction`: no row exists and the agent is not called. */
const START_CODES: Record<string, ExtractionFailure> = {
  not_authenticated: "forbidden",
  not_found: "not_found",
  run_in_progress: "run_in_progress",
  too_many_running: "too_many_running",
  invoice_run_limit: "invoice_run_limit",
  daily_limit: "daily_limit",
};

type Sleep = (ms: number) => Promise<void>;
const RETRY_DELAY_MS = 300;
const defaultSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Answers of `fail_extraction` after which retrying is pointless: the run is over, or the caller may not end it. */
const FINAL_FAIL_ERRORS = new Set(["already_finished", "forbidden", "not_found", "invalid_error_code", "not_authenticated"]);

/**
 * Ends a run as failed. `fail_extraction` reports errors as a returned value, not an exception, and the first attempt
 * can fail for a passing reason (a session that expired during the long agent call, a network blip), which would leave
 * the run `running` until the stale release. So: if it is not a final answer, renew the session and try once more.
 * Never throws: if even that fails the run is released as `timed_out` after 5 minutes.
 */
async function failRun(
  repo: ExtractionRepo,
  runId: string,
  code: StoredErrorCode,
  detail: string,
  sleep: Sleep,
): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { error } = await repo.fail(runId, code, detail);
      if (!error || FINAL_FAIL_ERRORS.has(error.message ?? "")) return;
    } catch {
      // Treated like a returned error: try once more.
    }
    if (attempt === 0) {
      try {
        await sleep(RETRY_DELAY_MS);
        await repo.refreshSession?.();
      } catch {
        // The retry still goes ahead.
      }
    }
  }
}

/** A code from the agent as one the database stores. `unauthorized` and `bad_request` mean a wiring problem here. */
function storedCode(code: string): StoredErrorCode {
  const parsed = storedErrorCodeSchema.safeParse(code);
  return parsed.success ? parsed.data : "internal_error";
}

/**
 * Runs one extraction for an invoice (spec 003 rules 1 to 12): start the row, fetch the file as the caller, ask the
 * agent, validate its answer, record it. The row is created FIRST so the limits and "one at a time" are database
 * rules, and every failure after that ends in `fail_extraction`: no run is left `running` by this code.
 *
 * Who may run it is decided by `start_extraction` (membership of the invoice's organization, enforced again by the
 * record functions and storage policies), so the caller only has to be signed in; the action checks the organization.
 * Never throws.
 */
export async function runExtraction(
  input: { orgId: unknown; invoiceId: unknown },
  deps: { repo: ExtractionRepo; agent: AgentClient; sleep?: Sleep },
): Promise<ExtractionResult> {
  const parsed = runInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, reason: "invalid_input" };
  const { repo, agent } = deps;
  const sleep = deps.sleep ?? defaultSleep;
  const fail = (runId: string, code: StoredErrorCode, detail: string) => failRun(repo, runId, code, detail, sleep);
  // Nothing is configured to call: say so before a row exists, so it uses none of the invoice's tries or the day's 50.
  if (agent.configured === false) return { ok: false, reason: "provider_unavailable" };

  let started: StartResult;
  try {
    started = await repo.start(parsed.data.invoiceId);
  } catch {
    return { ok: false, reason: "internal_error" };
  }
  if (!started.ok) {
    const reason = START_CODES[started.code] ?? "internal_error";
    const running = reason === "run_in_progress" ? invoiceIdSchema.safeParse(started.runningId) : null;
    return running?.success ? { ok: false, reason, runId: running.data } : { ok: false, reason };
  }
  const { run } = started;

  // The invoice must belong to the organization the person is looking at. A member of two organizations could
  // otherwise start a run on one organization's invoice from the other's page.
  if (run.orgId !== parsed.data.orgId) {
    await fail(run.runId, "internal_error", "wrong_organization");
    return { ok: false, reason: "not_found", runId: run.runId };
  }

  let bytes: Uint8Array | null;
  try {
    bytes = await repo.download(run.path);
  } catch {
    bytes = null;
  }
  if (!bytes) {
    await fail(run.runId, "internal_error", "download_failed");
    return { ok: false, reason: "internal_error", runId: run.runId };
  }
  if (bytes.byteLength !== run.sizeBytes) {
    await fail(run.runId, "file_mismatch", "size");
    return { ok: false, reason: "file_mismatch", runId: run.runId };
  }

  let reply: AgentResult;
  try {
    reply = await agent.extract({ bytes, sha256: run.sha256, contentType: run.contentType, requestId: run.runId });
  } catch {
    reply = { ok: false, code: "provider_unavailable" };
  }
  if (!reply.ok) {
    const code = storedCode(reply.code);
    await fail(run.runId, code, "agent");
    return { ok: false, reason: code, runId: run.runId };
  }

  const answer = agentAnswerSchema.safeParse(reply.body);
  if (!answer.success) {
    // Not even the field names go into the detail: the answer is the model's, shaped by the invoice's text.
    await fail(run.runId, "invalid_answer", "shape");
    return { ok: false, reason: "invalid_answer", runId: run.runId };
  }

  let recorded: { error: RepoError };
  try {
    // The agent call can take most of 45 seconds: make sure the session is still good for the two calls that follow.
    await repo.refreshSession?.();
    recorded = await repo.record(run.runId, answer.data);
  } catch {
    recorded = { error: { message: "unreachable" } };
  }
  if (!recorded.error) {
    return { ok: true, runId: run.runId, outcome: answer.data.problems.length > 0 ? "needs_review" : "succeeded" };
  }

  switch (recorded.error.message) {
    case "invalid_result":
      // The database's checks refused what the agent and Zod accepted: end the run so it does not sit in progress.
      await fail(run.runId, "invalid_answer", "invalid_result");
      return { ok: false, reason: "invalid_answer", runId: run.runId };
    case "already_finished":
      // The run was released as stale (it took more than 5 minutes) before the answer arrived: it is already over.
      return { ok: false, reason: "timed_out", runId: run.runId };
    case "forbidden":
    case "not_found":
      // Removed from the organization while the agent was working. Nothing can be recorded or failed by this person.
      return { ok: false, reason: "forbidden", runId: run.runId };
    default:
      await fail(run.runId, "internal_error", "record_failed");
      return { ok: false, reason: "internal_error", runId: run.runId };
  }
}

// ---------------------------------------------------------------------------------------------
// Reading the history of an invoice
// ---------------------------------------------------------------------------------------------

export type ExtractionRun = {
  id: string;
  invoiceId: string;
  status: "running" | "succeeded" | "needs_review" | "failed";
  startedAt: string;
  finishedAt: string | null;
  requestedBy: string | null;
  errorCode: string | null;
  vendorName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  totalMinor: number | null;
  taxMinor: number | null;
  confidence: Record<string, number>;
  overallConfidence: number | null;
  problems: string[];
  model: string | null;
  promptVersion: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number | null;
  usedVision: boolean | null;
};

export interface ExtractionQueryRepo {
  /** The invoice's runs, newest first, for members only (an empty list otherwise). Throws on database errors. */
  list(invoiceId: string): Promise<ExtractionRun[]>;
}

/** An invoice's runs, newest first. A bad id or someone else's invoice gives an empty list, like a missing one. */
export async function listExtractions(
  input: { invoiceId: unknown },
  deps: { repo: ExtractionQueryRepo },
): Promise<ExtractionRun[]> {
  const id = invoiceIdSchema.safeParse(input.invoiceId);
  return id.success ? deps.repo.list(id.data) : [];
}
