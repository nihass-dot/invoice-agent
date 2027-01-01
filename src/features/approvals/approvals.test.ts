import { describe, expect, it, vi } from "vitest";
import { amountText, parseAmount, urgency } from "./format";
import { blockMessage, CORRECTION_MESSAGES, DECISION_MESSAGES, READING_REQUEST_MESSAGES, RULE_REASONS, ruleReason, SETTINGS_MESSAGES } from "./messages";
import { approvalBlock, canCorrect, canDecide, canReopen, canEditSettings } from "./permissions";
import { correctionSchema, decisionSchema, settingsSchema } from "./schema";
import { correct, decide, getTask, getTimeline, listQueue, reopen, requestReading, saveSettings, type ApprovalRepo, type ApprovalTask, type QueueTask } from "./service";

const orgId = "11111111-1111-4111-8111-111111111111";
const taskId = "22222222-2222-4222-8222-222222222222";
const extractionId = "33333333-3333-4333-8333-333333333333";
const task: ApprovalTask = {
  id: taskId,
  invoiceId: "44444444-4444-4444-8444-444444444444",
  extractionId,
  status: "pending",
  createdAt: "2026-12-30T00:00:00Z",
  dueAt: "2027-01-01T00:00:00Z",
  expiresAt: "2027-01-05T00:00:00Z",
  escalatedAt: null,
  reasons: [],
  decision: null,
};

function fakeRepo(over: Partial<ApprovalRepo> = {}) {
  return {
    listTasks: vi.fn(async () => ({ rows: [], total: 0 })),
    findTask: vi.fn(async () => task),
    decide: vi.fn(async () => ({ error: null })),
    correct: vi.fn(async () => ({ id: "55555555-5555-4555-8555-555555555555", error: null })),
    getSettings: vi.fn(),
    saveSettings: vi.fn(async () => ({ error: null })),
    listTimeline: vi.fn(async () => []),
    requestReading: vi.fn(async () => ({ asked: true, error: null })),
    reopen: vi.fn(async () => ({ error: null })),
    ...over,
  } satisfies ApprovalRepo;
}

describe("who may do what", () => {
  it("lets approvers, admins and owners decide, and only admins and owners change settings", () => {
    const roles = ["member", "approver", "admin", "owner"] as const;
    expect(roles.filter(canDecide)).toEqual(["approver", "admin", "owner"]);
    expect(roles.filter(canEditSettings)).toEqual(["admin", "owner"]);
  });

  it("lets those who may approve an invoice correct it: nobody but an owner their own upload", () => {
    const roles = ["member", "approver", "admin", "owner"] as const;
    expect(roles.filter((role) => canCorrect({ role, isUploader: false }))).toEqual(["approver", "admin", "owner"]);
    expect(roles.filter((role) => canCorrect({ role, isUploader: true }))).toEqual(["owner"]);
  });

  it("says why someone can only reject", () => {
    const base = { role: "admin", isUploader: false, totalMinor: 100, currency: "USD" } as const;
    expect(approvalBlock(base)).toBeNull();
    expect(approvalBlock({ ...base, totalMinor: 0 })).toBeNull(); // rule 9: a person may approve zero
    expect(approvalBlock({ ...base, isUploader: true })).toBe("own_invoice");
    expect(approvalBlock({ ...base, isUploader: true, role: "owner" })).toBeNull(); // rule 10
    expect(approvalBlock({ ...base, totalMinor: null })).toBe("missing_total");
    expect(approvalBlock({ ...base, currency: null })).toBe("missing_total");
    expect(approvalBlock({ ...base, totalMinor: -1 })).toBe("negative_total");
  });
});

describe("amounts", () => {
  it("reads what people type, exactly, in the currency's own decimals", () => {
    expect(parseAmount("500", "USD")).toBe(50_000);
    expect(parseAmount(" 1.15 ", "USD")).toBe(115);
    expect(parseAmount("500.5", "USD")).toBe(50_050);
    expect(parseAmount("500", "JPY")).toBe(500);
    expect(parseAmount("1.234", "KWD")).toBe(1_234);
    expect(parseAmount("10000000000000", "USD")).toBe(1e15);
  });

  it("refuses anything unclear or too large", () => {
    for (const text of ["", "-5", "1,500", "1.234", "1e3", "abc", ".5", "5.", "10000000000000.01"]) expect(parseAmount(text, "USD"), text).toBeNull();
    expect(parseAmount("5.0", "JPY")).toBeNull();
  });

  it("writes an amount back the way it can be read again", () => {
    for (const [minor, currency, text] of [[0, "USD", "0.00"], [5, "USD", "0.05"], [50_050, "USD", "500.50"], [500, "JPY", "500"], [1_234, "KWD", "1.234"]] as const) {
      expect(amountText(minor, currency)).toBe(text);
      expect(parseAmount(text, currency)).toBe(minor);
    }
    expect(amountText(-500, "USD")).toBe("-5.00"); // a credit note, as it was read
  });
});

describe("the clock (rule 13)", () => {
  const at = (iso: string, escalatedAt: string | null = null) => urgency({ ...task, escalatedAt }, new Date(iso));
  it("is due soon from half time, overdue from the deadline, and overdue once escalated", () => {
    expect(at("2026-12-30T23:59:59Z")).toBe("waiting");
    expect(at("2026-12-31T00:00:00Z")).toBe("due_soon");
    expect(at("2026-12-31T23:59:59Z")).toBe("due_soon");
    expect(at("2027-01-01T00:00:00Z")).toBe("overdue");
    expect(at("2026-12-30T01:00:00Z", "2026-12-30T00:59:00Z")).toBe("overdue");
  });
});

describe("the decision input", () => {
  const input = { orgId, taskId, extractionId, decision: "rejected", reason: "Wrong amount" };
  it("needs a reason to reject, and none to approve", () => {
    expect(decisionSchema.safeParse(input).success).toBe(true);
    expect(decisionSchema.safeParse({ ...input, reason: "  \r\n " }).error?.issues[0].message).toBe("reason_required");
    expect(decisionSchema.safeParse({ ...input, decision: "approved", reason: "" }).success).toBe(true);
  });

  it("counts characters like the database: 500 emoji or line breaks fit, 501 do not", () => {
    expect(decisionSchema.safeParse({ ...input, reason: "😀".repeat(500) }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...input, reason: `a${"\r\n".repeat(498)}b` }).success).toBe(true);
    expect(decisionSchema.safeParse({ ...input, reason: "a".repeat(501) }).error?.issues[0].message).toBe("reason_too_long");
  });

  it("takes an empty reading id as none, and refuses other words", () => {
    expect(decisionSchema.parse({ ...input, extractionId: "" }).extractionId).toBeNull();
    for (const bad of [{ extractionId: "x" }, { taskId: "x" }, { decision: "expired" }, { reason: null }]) {
      expect(decisionSchema.safeParse({ ...input, ...bad }).success).toBe(false);
    }
  });
});

describe("the settings input", () => {
  const form = { enabled: true, maxAmount: "500.50", dailyMaxAmount: "2000", currency: " eur ", minConfidence: "90", slaHours: "48" };
  it("turns what was typed into what is stored", () => {
    expect(settingsSchema.parse(form)).toEqual({ enabled: true, maxMinor: 50_050, dailyMaxMinor: 200_000, currency: "EUR", minConfidence: 0.9, slaHours: 48 });
  });

  it("keeps every number inside its range", () => {
    const ok = (over: object) => settingsSchema.safeParse({ ...form, ...over }).success;
    expect([ok({ minConfidence: "50" }), ok({ minConfidence: "100" }), ok({ slaHours: "1" }), ok({ slaHours: "168" })]).toEqual([true, true, true, true]);
    for (const bad of [{ minConfidence: "49" }, { minConfidence: "101" }, { minConfidence: "90.5" }, { slaHours: "0" }, { slaHours: "169" }, { slaHours: "" }, { currency: "ZZZ" }, { currency: "US" }, { maxAmount: "1,000" }, { dailyMaxAmount: "" }, { dailyMaxAmount: "-1" }]) {
      expect(ok(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

describe("deciding", () => {
  const input = { orgId, taskId, extractionId, decision: "approved", reason: "" };

  it("records the decision against the reading that was shown", async () => {
    const repo = fakeRepo();
    expect(await decide(input, "approver", { repo })).toEqual({ ok: true, decision: "approved" });
    expect(repo.decide).toHaveBeenCalledWith({ ...input });
  });

  it("stops a member, bad input and another organization's task before the database is asked to record", async () => {
    const repo = fakeRepo({ findTask: vi.fn(async () => null) });
    expect(await decide(input, "member", { repo })).toEqual({ ok: false, reason: "forbidden" });
    expect(await decide({ ...input, taskId: "x" }, "owner", { repo })).toEqual({ ok: false, reason: "invalid_input" });
    expect(await decide({ ...input, decision: "rejected" }, "owner", { repo })).toEqual({ ok: false, reason: "reason_required" });
    expect(repo.findTask).not.toHaveBeenCalled();
    expect(await decide(input, "owner", { repo })).toEqual({ ok: false, reason: "not_found" });
    expect(repo.decide).not.toHaveBeenCalled();
  });

  it("passes every refusal of the database on, and never throws", async () => {
    const refusal = async (message: string, detail?: string) => {
      const result = await decide(input, "owner", { repo: fakeRepo({ decide: async () => ({ error: { message, detail } }) }) });
      return result.ok ? "ok" : result.reason;
    };
    for (const code of ["forbidden", "not_found", "stale_extraction", "own_invoice", "reason_required", "reason_too_long", "missing_total", "negative_total"]) {
      expect(await refusal(code)).toBe(code);
    }
    for (const status of ["approved", "rejected", "expired"]) expect(await refusal("already_decided", status)).toBe(`already_${status}`);
    expect(await refusal("already_decided")).toBe("already_decided");
    expect(await refusal("not_authenticated")).toBe("forbidden");
    expect(await refusal("connection lost")).toBe("unavailable");
    const down = fakeRepo({ decide: async () => Promise.reject(new Error("down")) });
    expect(await decide(input, "owner", { repo: down })).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the correction input", () => {
  const form = { vendorName: " Acme Ltd ", invoiceNumber: "A-1", invoiceDate: "2026-12-01", dueDate: "2026-12-31", currency: "usd", total: "1250.50", tax: "0" };
  const wrong = (over: object) => [...new Set(correctionSchema.safeParse({ ...form, ...over }).error?.issues.map((issue) => issue.path[0]))];

  it("turns what was typed into what is stored, in the currency's own decimals", () => {
    expect(correctionSchema.parse(form)).toEqual({
      vendorName: "Acme Ltd", invoiceNumber: "A-1", invoiceDate: "2026-12-01", dueDate: "2026-12-31", currency: "USD", totalMinor: 125_050, taxMinor: 0,
    });
    expect(correctionSchema.parse({ ...form, currency: "JPY", total: "500" }).totalMinor).toBe(500);
  });

  it("takes an empty field as not stated", () => {
    const empty = { vendorName: " ", invoiceNumber: "", invoiceDate: "", dueDate: "", currency: "", total: "", tax: "" };
    expect(Object.values(correctionSchema.parse(empty))).toEqual(Array(7).fill(null));
  });

  it("names the field that is wrong", () => {
    expect(wrong({ vendorName: "😀".repeat(200) })).toEqual([]);
    expect(wrong({ vendorName: "a".repeat(201) })).toEqual(["vendorName"]);
    expect(wrong({ invoiceNumber: "a".repeat(101) })).toEqual(["invoiceNumber"]);
    for (const day of ["2026-02-30", "1989-12-31", "2999-01-01", "1 May"]) expect(wrong({ invoiceDate: day, dueDate: "" }), day).toEqual(["invoiceDate"]);
    expect(wrong({ dueDate: "2026-11-30" })).toEqual(["dueDate"]);
    expect(wrong({ currency: "ZZZ" })).toEqual(["currency"]);
    expect(wrong({ currency: "" })).toEqual(["currency"]); // an amount needs one
    for (const total of ["-5", "1,250", "1.234", "abc"]) expect(wrong({ total }), total).toEqual(["total"]);
    expect(wrong({ tax: "1250.51" })).toEqual(["tax"]);
    expect(correctionSchema.safeParse({ ...form, total: "-5.00" }).error?.issues[0].message).toMatch(/credit note.*only rejected/);
    expect(correctionSchema.safeParse({ ...form, tax: "-1" }).error?.issues[0].message).toMatch(/tax cannot be below zero/);
  });
});

describe("correcting", () => {
  const form = { vendorName: "Acme", invoiceNumber: "", invoiceDate: "", dueDate: "", currency: "USD", total: "250", tax: "" };
  const input = { orgId, taskId, extractionId, form };
  const values = { vendorName: "Acme", invoiceNumber: null, invoiceDate: null, dueDate: null, currency: "USD", totalMinor: 25_000, taxMinor: null };

  it("records the values against the ones that were shown", async () => {
    const repo = fakeRepo();
    expect(await correct(input, "approver", { repo })).toEqual({ ok: true, extractionId: "55555555-5555-4555-8555-555555555555" });
    expect(repo.correct).toHaveBeenCalledExactlyOnceWith({ orgId, taskId, extractionId, values });
    await correct({ ...input, extractionId: "" }, "owner", { repo });
    expect(repo.correct).toHaveBeenLastCalledWith({ orgId, taskId, extractionId: null, values });
  });

  it("stops a member, bad input and another organization's task before the database is asked to record", async () => {
    const repo = fakeRepo({ findTask: vi.fn(async () => null) });
    expect(await correct(input, "member", { repo })).toEqual({ ok: false, reason: "forbidden" });
    expect(await correct({ ...input, taskId: "x" }, "owner", { repo })).toEqual({ ok: false, reason: "invalid_input" });
    expect(await correct({ ...input, form: null }, "owner", { repo })).toMatchObject({ ok: false, reason: "invalid" });
    expect(await correct({ ...input, form: { ...form, total: "x", currency: "US" } }, "owner", { repo })).toMatchObject({
      ok: false, reason: "invalid", fields: { currency: expect.any(String) },
    });
    expect(repo.findTask).not.toHaveBeenCalled();
    expect(await correct(input, "owner", { repo })).toEqual({ ok: false, reason: "not_found" });
    expect(repo.correct).not.toHaveBeenCalled();
  });

  it("passes every refusal of the database on, and never throws", async () => {
    const refusal = async (message: string) => correct(input, "owner", { repo: fakeRepo({ correct: async () => ({ id: null, error: { message } }) }) });
    for (const code of ["forbidden", "not_found", "own_invoice", "stale_extraction", "nothing_changed", "correction_limit", "already_decided"]) {
      expect(await refusal(code)).toEqual({ ok: false, reason: code });
    }
    expect(await refusal("invalid_values")).toEqual({ ok: false, reason: "invalid", fields: {} });
    expect(await refusal("not_authenticated")).toEqual({ ok: false, reason: "forbidden" });
    expect(await refusal("boom")).toEqual({ ok: false, reason: "unavailable" });
    const down = fakeRepo({ correct: async () => Promise.reject(new Error("down")) });
    expect(await correct(input, "owner", { repo: down })).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("the queue and the task", () => {
  const row = { taskId } as QueueTask;
  it("shows the last page for a page past the end, and page 1 for nonsense", async () => {
    const listTasks = vi.fn(async (_org: string, page: number) => (page <= 2 ? { rows: [row], total: 26 } : { rows: [], total: 0 }));
    expect(await listQueue({ orgId, page: "9" }, { repo: fakeRepo({ listTasks }) })).toMatchObject({ page: 2, totalPages: 2, clamped: true, total: 26 });
    expect(await listQueue({ orgId, page: "abc" }, { repo: fakeRepo({ listTasks }) })).toMatchObject({ page: 1, clamped: false });
  });

  it("does not ask the database about an id that is not one", async () => {
    const repo = fakeRepo();
    expect(await getTask({ orgId, taskId: "../x" }, { repo })).toBeNull();
    expect(repo.findTask).not.toHaveBeenCalled();
  });
});

describe("another reading", () => {
  const invoiceId = task.invoiceId;
  it("is asked for once, and says when it was already asked for", async () => {
    const repo = fakeRepo();
    expect(await requestReading({ invoiceId }, { repo })).toEqual({ ok: true, asked: true });
    expect(repo.requestReading).toHaveBeenCalledExactlyOnceWith(invoiceId);
    const again = fakeRepo({ requestReading: async () => ({ asked: false, error: null }) });
    expect(await requestReading({ invoiceId }, { repo: again })).toEqual({ ok: true, asked: false });
  });

  it("turns each refusal into its reason, and anything else into 'unavailable'", async () => {
    const refusal = (message: string) => requestReading({ invoiceId }, { repo: fakeRepo({ requestReading: async () => ({ asked: false, error: { message } }) }) });
    for (const code of ["not_found", "not_waiting", "run_in_progress", "invoice_run_limit", "daily_limit", "values_corrected"]) {
      expect(await refusal(code)).toEqual({ ok: false, reason: code });
    }
    expect(await refusal("not_authenticated")).toEqual({ ok: false, reason: "forbidden" });
    expect(await refusal("boom")).toEqual({ ok: false, reason: "unavailable" });
    const down = fakeRepo({ requestReading: async () => Promise.reject(new Error("down")) });
    expect(await requestReading({ invoiceId }, { repo: down })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("does not ask the database about an id that is not one", async () => {
    const repo = fakeRepo();
    expect(await requestReading({ invoiceId: "../x" }, { repo })).toEqual({ ok: false, reason: "invalid_input" });
    expect(await getTimeline({ invoiceId: "../x" }, { repo })).toEqual([]);
    expect(repo.requestReading).not.toHaveBeenCalled();
    expect(repo.listTimeline).not.toHaveBeenCalled();
  });
});

describe("opening an invoice again", () => {
  const invoiceId = "00000000-0000-4000-8000-000000000001";

  it("asks the database with the cleaned reason", async () => {
    const repo = fakeRepo();
    expect(await reopen({ invoiceId, reason: "  Wrong click  " }, "admin", { repo })).toEqual({ ok: true });
    expect(repo.reopen).toHaveBeenCalledExactlyOnceWith(invoiceId, "Wrong click");
  });

  it("refuses a member and an approver before the database is asked", async () => {
    const repo = fakeRepo();
    for (const role of ["member", "approver"] as const) {
      expect(await reopen({ invoiceId, reason: "why" }, role, { repo })).toEqual({ ok: false, reason: "forbidden" });
    }
    expect(repo.reopen).not.toHaveBeenCalled();
  });

  it("needs a reason of at most 500 characters and a real id, before the database is asked", async () => {
    const repo = fakeRepo();
    expect(await reopen({ invoiceId, reason: "   " }, "admin", { repo })).toEqual({ ok: false, reason: "reason_required" });
    expect(await reopen({ invoiceId, reason: "a".repeat(501) }, "admin", { repo })).toEqual({ ok: false, reason: "reason_too_long" });
    expect(await reopen({ invoiceId: "../x", reason: "why" }, "admin", { repo })).toEqual({ ok: false, reason: "invalid_input" });
    expect(repo.reopen).not.toHaveBeenCalled();
  });

  it("turns each refusal into its reason, and anything else into 'unavailable'", async () => {
    const refusal = (message: string) => reopen({ invoiceId, reason: "why" }, "owner", { repo: fakeRepo({ reopen: async () => ({ error: { message } }) }) });
    for (const code of ["not_found", "forbidden", "not_reopenable", "reason_required", "reason_too_long"]) {
      expect(await refusal(code)).toEqual({ ok: false, reason: code });
    }
    expect(await refusal("not_authenticated")).toEqual({ ok: false, reason: "forbidden" });
    expect(await refusal("boom")).toEqual({ ok: false, reason: "unavailable" });
    const down = fakeRepo({ reopen: async () => Promise.reject(new Error("down")) });
    expect(await reopen({ invoiceId, reason: "why" }, "owner", { repo: down })).toEqual({ ok: false, reason: "unavailable" });
  });

  it("is offered once: to owners and admins when it needs attention, to owners alone when rejected", () => {
    const offered = (status: string, reopened = false) => (["owner", "admin", "approver", "member"] as const).filter((role) => canReopen({ role, status, reopened }));
    expect(offered("needs_attention")).toEqual(["owner", "admin"]);
    expect(offered("rejected")).toEqual(["owner"]);
    for (const status of ["approved", "processing", "awaiting_approval", "uploaded"]) expect(offered(status)).toEqual([]);
    expect(offered("rejected", true)).toEqual([]);
  });
});

describe("saving settings", () => {
  const form = { enabled: false, maxAmount: "0", dailyMaxAmount: "0", currency: "USD", minConfidence: "90", slaHours: "48" };
  it("saves for admins and owners only", async () => {
    const repo = fakeRepo();
    expect(await saveSettings({ orgId, form }, "approver", { repo })).toEqual({ ok: false, reason: "forbidden" });
    expect(await saveSettings({ orgId, form }, "member", { repo })).toEqual({ ok: false, reason: "forbidden" });
    expect(repo.saveSettings).not.toHaveBeenCalled();
    expect(await saveSettings({ orgId, form }, "admin", { repo })).toEqual({ ok: true });
  });

  it("names every field that is wrong, and reports what the database said", async () => {
    const wrong = await saveSettings({ orgId, form: { ...form, slaHours: "0", currency: "nope" } }, "owner", { repo: fakeRepo() });
    expect(wrong).toMatchObject({ ok: false, reason: "invalid", fields: { slaHours: expect.any(String), currency: expect.any(String) } });
    const amount = await saveSettings({ orgId, form: { ...form, maxAmount: "-1" } }, "owner", { repo: fakeRepo() });
    expect(amount).toMatchObject({ ok: false, fields: { maxAmount: expect.any(String) } });
    const daily = await saveSettings({ orgId, form: { ...form, dailyMaxAmount: "x" } }, "owner", { repo: fakeRepo() });
    expect(daily).toMatchObject({ ok: false, fields: { dailyMaxAmount: expect.any(String) } });
    const answer = async (message: string) => saveSettings({ orgId, form }, "owner", { repo: fakeRepo({ saveSettings: async () => ({ error: { message } }) }) });
    expect(await answer("forbidden")).toEqual({ ok: false, reason: "forbidden" });
    expect(await answer("boom")).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("messages", () => {
  it("are plain words, each different, and never show a code", () => {
    const decisions = Object.values(DECISION_MESSAGES);
    expect(new Set(decisions).size).toBe(decisions.length);
    const corrections = Object.values(CORRECTION_MESSAGES);
    expect(new Set(corrections).size).toBe(corrections.length);
    for (const message of [...decisions, ...corrections, ...Object.values(SETTINGS_MESSAGES), ...Object.values(READING_REQUEST_MESSAGES), ...Object.values(RULE_REASONS)]) {
      expect(message.length).toBeGreaterThan(15);
      expect(message).not.toMatch(/[_<>{}]/);
    }
    expect(DECISION_MESSAGES.stale_extraction).toMatch(/invoice changed/);
    expect(blockMessage("own_invoice")).toMatch(/someone else has to approve/);
  });

  it("explain all 15 rule reasons, and never show an unknown one as stored", () => {
    expect(Object.keys(RULE_REASONS)).toHaveLength(15);
    expect(ruleReason("above_limit")).toMatch(/above the limit/);
    for (const odd of ["<b>x</b>", "constructor", "__proto__"]) expect(ruleReason(odd)).toMatch(/needs a person/);
  });
});
