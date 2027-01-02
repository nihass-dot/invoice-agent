import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { createInvoiceRepo } from "@/features/invoices/repo";
import { uploadInvoice } from "@/features/invoices/service";
import { createMemberRepo } from "@/features/members/repo";
import type { OrgRole } from "@/features/organizations/service";
import { ageTask, finishRun, judgeSlowly, readAgain, readyToJudge, waitForPerson, type WorkflowReading } from "@/test/database";
import { addMember, createOrgFixture, makeOrg, type OrgFixture } from "@/test/fixtures";
import { createTestUser, type TestUser } from "@/test/integration";
import { uniquePdf } from "@/test/samples";
import { createApprovalRepo } from "./repo";
import { correct, decide, getSettings, getTask, getTimeline, listQueue, reopen, requestReading, saveSettings } from "./service";
import { createDashboardRepo } from "../dashboard/repo";
import { createExtractionQueryRepo } from "../extractions/repo";
import { createInvoiceQueryRepo } from "../invoices/repo";

// Spec 004 T8: the web side against the real local Supabase, as real signed-in people.
// Run `npm run db:start` first, then `npm run test:integration`.

let f: OrgFixture;
beforeAll(async () => {
  f = await createOrgFixture("approvals");
});

const deps = (user: TestUser) => ({ repo: createApprovalRepo(user.client) });

/** An invoice waiting for a person, uploaded by `by`. */
async function waiting(by: TestUser, reading?: WorkflowReading | "unreadable") {
  const uploaded = await uploadInvoice({ orgId: f.orgId, file: { bytes: uniquePdf(), name: "bill.pdf" } }, { repo: createInvoiceRepo(by.client) });
  if (!uploaded.ok) throw new Error(`Could not upload: ${uploaded.reason}`);
  const taskId = await waitForPerson(uploaded.invoiceId, reading);
  return { invoiceId: uploaded.invoiceId, taskId };
}

async function press(user: TestUser, role: OrgRole, taskId: string, decision: "approved" | "rejected", over: { reason?: string; extractionId?: string } = {}) {
  const task = await getTask({ orgId: f.orgId, taskId }, deps(user));
  return decide(
    { orgId: f.orgId, taskId, extractionId: over.extractionId ?? task?.extractionId ?? "", decision, reason: over.reason ?? "" },
    role,
    deps(user),
  );
}

describe("deciding, by role", () => {
  it("lets an approver, an admin and an owner approve", async () => {
    for (const [user, role] of [[f.approver, "approver"], [f.admin, "admin"], [f.owner, "owner"]] as const) {
      const { taskId } = await waiting(f.member);
      expect(await press(user, role, taskId, "approved")).toEqual({ ok: true, decision: "approved" });
      expect(await getTask({ orgId: f.orgId, taskId }, deps(user))).toMatchObject({ status: "approved", reasons: ["auto_disabled", "above_limit"], decision: { reason: null, selfApproved: false } });
    }
  });

  it("refuses a member, here and in the database when the role check is bypassed", async () => {
    const { taskId } = await waiting(f.member);
    expect(await press(f.member, "member", taskId, "rejected", { reason: "No" })).toEqual({ ok: false, reason: "forbidden" });
    expect(await press(f.member, "owner", taskId, "rejected", { reason: "No" })).toEqual({ ok: false, reason: "forbidden" });
    await expect(listQueue({ orgId: f.orgId, page: 1 }, deps(f.member))).rejects.toThrow(/forbidden/);
  });

  it("shows another organization nothing", async () => {
    const { taskId } = await waiting(f.member);
    expect(await getTask({ orgId: f.orgId, taskId }, deps(f.stranger))).toBeNull();
    expect(await press(f.stranger, "owner", taskId, "approved")).toEqual({ ok: false, reason: "not_found" });
    // Their own organization's page with this task's id, and the function called directly.
    expect(await getTask({ orgId: f.strangerOrgId, taskId }, deps(f.stranger))).toBeNull();
    const direct = await createApprovalRepo(f.stranger.client).decide({ orgId: f.strangerOrgId, taskId, extractionId: null, decision: "rejected", reason: "No" });
    expect(direct.error?.message).toBe("not_found");
    await expect(listQueue({ orgId: f.orgId, page: 1 }, deps(f.stranger))).rejects.toThrow(/forbidden/);
  });

  it("refuses someone who was removed while the page was open", async () => {
    const leaver = await createTestUser("approvals-leaver");
    await addMember(f.owner, f.orgId, leaver, "approver");
    const { taskId } = await waiting(f.member);
    const extractionId = (await getTask({ orgId: f.orgId, taskId }, deps(leaver)))!.extractionId!;
    expect(await createMemberRepo(f.owner.client).remove(f.orgId, leaver.userId)).toMatchObject({ removed: true });
    expect(await press(leaver, "approver", taskId, "approved", { extractionId })).toEqual({ ok: false, reason: "not_found" });
    expect(await getTask({ orgId: f.orgId, taskId }, deps(f.owner))).toMatchObject({ status: "pending" });
  });
});

describe("what a decision needs", () => {
  it("lets nobody but an owner approve their own upload; everyone may reject it", async () => {
    const own = await waiting(f.approver);
    expect(await press(f.approver, "approver", own.taskId, "approved")).toEqual({ ok: false, reason: "own_invoice" });
    expect(await press(f.approver, "approver", own.taskId, "rejected", { reason: "Uploaded twice" })).toEqual({ ok: true, decision: "rejected" });

    const owners = await waiting(f.owner);
    expect(await press(f.owner, "owner", owners.taskId, "approved")).toEqual({ ok: true, decision: "approved" });
    expect(await getTask({ orgId: f.orgId, taskId: owners.taskId }, deps(f.owner))).toMatchObject({ decision: { selfApproved: true } });
  });

  it("keeps the first of two decisions, also when both arrive at once", async () => {
    const { taskId } = await waiting(f.member);
    const both = await Promise.all([press(f.approver, "approver", taskId, "approved"), press(f.admin, "admin", taskId, "rejected", { reason: "Too high" })]);
    const winner = both.find((result) => result.ok);
    expect(both.filter((result) => result.ok)).toHaveLength(1);
    const status = winner?.ok ? winner.decision : "none";
    expect(both.find((result) => !result.ok)).toEqual({ ok: false, reason: `already_${status}` });
    expect(await press(f.owner, "owner", taskId, "approved")).toEqual({ ok: false, reason: `already_${status}` });
    expect(await getTask({ orgId: f.orgId, taskId }, deps(f.owner))).toMatchObject({ status });
  });

  it("refuses a decision on a reading that was replaced, then takes one on the new reading", async () => {
    const { invoiceId, taskId } = await waiting(f.member);
    const seen = (await getTask({ orgId: f.orgId, taskId }, deps(f.approver)))!.extractionId!;
    await readAgain(invoiceId, { total: 99_000 });
    expect(await press(f.approver, "approver", taskId, "approved", { extractionId: seen })).toEqual({ ok: false, reason: "stale_extraction" });
    expect(await press(f.approver, "approver", taskId, "approved")).toEqual({ ok: true, decision: "approved" });
  });

  it("only rejects an invoice without a total, with a negative one, or that nobody could read; zero can be approved", async () => {
    for (const [reading, reason] of [[{ total: null }, "missing_total"], [{ currency: null }, "missing_total"], [{ total: -500 }, "negative_total"], ["unreadable", "missing_total"]] as const) {
      const { taskId } = await waiting(f.member, reading);
      expect(await press(f.approver, "approver", taskId, "approved")).toEqual({ ok: false, reason });
      expect(await press(f.approver, "approver", taskId, "rejected", { reason: "Cannot pay this" })).toEqual({ ok: true, decision: "rejected" });
    }
    const zero = await waiting(f.member, { total: 0 });
    expect(await press(f.approver, "approver", zero.taskId, "approved")).toEqual({ ok: true, decision: "approved" });
  });

  it("stores the reason as typed, and takes 500 characters whatever they are", async () => {
    const { taskId } = await waiting(f.member);
    const reason = "<b>é😀</b>".padEnd(501, "x"); // 500 characters: the emoji is two units
    expect(await press(f.approver, "approver", taskId, "rejected", { reason })).toEqual({ ok: true, decision: "rejected" });
    expect((await getTask({ orgId: f.orgId, taskId }, deps(f.member)))?.decision?.reason).toBe(reason);
  });
});

describe("the queue", () => {
  it("lists only what waits, the earliest deadline first, with who uploaded it", async () => {
    const later = await waiting(f.member, { vendor: "Later" });
    const overdue = await waiting(f.approver, { vendor: "Overdue" });
    const decided = await waiting(f.member);
    await ageTask(overdue.taskId, 49);
    await press(f.approver, "approver", decided.taskId, "approved");

    const { rows, total } = await listQueue({ orgId: f.orgId, page: 1 }, deps(f.approver));
    const ids = rows.map((row) => row.taskId);
    expect(total).toBe(rows.length);
    expect(ids[0]).toBe(overdue.taskId);
    expect(ids).toContain(later.taskId);
    expect(ids).not.toContain(decided.taskId);
    expect(rows[0]).toMatchObject({ vendorName: "Overdue", totalMinor: 20_000, currency: "USD", uploaderEmail: f.approver.email });
  });

  it("answers an unknown task like another organization's", async () => {
    expect(await getTask({ orgId: f.orgId, taskId: randomUUID() }, deps(f.owner))).toBeNull();
  });
});

describe("the timeline and the statuses", () => {
  it("record every step with who did it, for members only", async () => {
    const { invoiceId, taskId } = await waiting(f.owner, { vendor: "Never In The Timeline" });
    const progress = async (user: TestUser) => createDashboardRepo(user.client).listProgress(f.orgId, [invoiceId]);
    expect(await progress(f.member)).toEqual([expect.objectContaining({ invoiceId, runStatus: "awaiting_human", outcome: null, task: expect.objectContaining({ id: taskId }) })]);
    expect(await progress(f.stranger)).toEqual([]);
    await press(f.owner, "owner", taskId, "approved", { reason: "Checked" });
    await finishRun(invoiceId, "approved");

    const timeline = await getTimeline({ invoiceId }, deps(f.member));
    expect(timeline.map((entry) => entry.event)).toEqual([
      "run_queued", "run_started", "extraction_started", "extraction_finished", "rules_decided", "ledger_hold", "task_created",
      "decision_made", "ledger_post", "run_finished",
    ]);
    const times = timeline.map((entry) => Date.parse(entry.at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(Math.abs(Date.now() - times[7])).toBeLessThan(300_000);
    expect(timeline[7]).toMatchObject({ actorType: "user", actorEmail: f.owner.email, note: "Checked", detail: { self_approved: true } });
    expect(JSON.stringify(timeline)).not.toContain("Never In The Timeline");
    expect(await getTimeline({ invoiceId }, deps(f.stranger))).toEqual([]);

    expect((await createInvoiceQueryRepo(f.member.client).find(invoiceId))?.status).toBe("approved");
    expect(await progress(f.member)).toEqual([expect.objectContaining({ runStatus: "completed", outcome: "approved", task: null })]);
  });

  it("let any member ask for another reading, once, while a person is waited for", async () => {
    const { invoiceId, taskId } = await waiting(f.approver);
    expect(await requestReading({ invoiceId }, deps(f.stranger))).toEqual({ ok: false, reason: "not_found" });
    expect(await requestReading({ invoiceId }, deps(f.member))).toEqual({ ok: true, asked: true });
    expect(await requestReading({ invoiceId }, deps(f.approver))).toEqual({ ok: true, asked: false });
    await press(f.owner, "owner", taskId, "rejected", { reason: "No" });
    expect(await requestReading({ invoiceId }, deps(f.member))).toEqual({ ok: false, reason: "not_waiting" });
  });
});

describe("correcting the values of a waiting invoice", () => {
  const form = { vendorName: "Acme Ltd", invoiceNumber: "", invoiceDate: "", dueDate: "", currency: "USD", total: "250.00", tax: "" };
  const save = async (user: TestUser, role: OrgRole, taskId: string, over: { extractionId?: string; form?: Partial<typeof form> } = {}) => {
    const task = await getTask({ orgId: f.orgId, taskId }, deps(user));
    return correct({ orgId: f.orgId, taskId, extractionId: over.extractionId ?? task?.extractionId ?? "", form: { ...form, ...over.form } }, role, deps(user));
  };

  it("keeps what was read, and the decision is about the corrected values", async () => {
    const { invoiceId, taskId } = await waiting(f.member);
    const read = (await getTask({ orgId: f.orgId, taskId }, deps(f.approver)))!.extractionId!;
    const saved = await save(f.approver, "approver", taskId);
    if (!saved.ok) throw new Error(saved.reason);

    const runs = await createExtractionQueryRepo(f.member.client).list(invoiceId);
    expect(runs.find((run) => run.id === saved.extractionId)).toMatchObject({ recordedBy: "person", correctedFrom: read, totalMinor: 25_000, requestedBy: f.approver.userId });
    expect(runs.find((run) => run.id === read)).toMatchObject({ recordedBy: "workflow", totalMinor: 20_000 });
    const { rows } = await listQueue({ orgId: f.orgId, page: 1 }, deps(f.approver));
    expect(rows.find((row) => row.taskId === taskId)).toMatchObject({ corrected: true, totalMinor: 25_000 });
    expect((await getTimeline({ invoiceId }, deps(f.member))).at(-1)).toMatchObject({
      event: "values_corrected", actorEmail: f.approver.email, detail: { extraction_id: saved.extractionId, fields: ["total_minor"] },
    });

    expect(await requestReading({ invoiceId }, deps(f.member))).toEqual({ ok: false, reason: "values_corrected" });
    expect(await press(f.admin, "admin", taskId, "approved", { extractionId: read })).toEqual({ ok: false, reason: "stale_extraction" });
    expect(await press(f.admin, "admin", taskId, "approved")).toEqual({ ok: true, decision: "approved" });
    expect(await save(f.admin, "admin", taskId, { form: { total: "1" } })).toEqual({ ok: false, reason: "already_decided" });
  });

  it("lets an invoice without a total be approved, also when nothing could be read", async () => {
    for (const reading of [{ total: null }, "unreadable"] as const) {
      const { taskId } = await waiting(f.member, reading);
      expect(await save(f.admin, "admin", taskId)).toMatchObject({ ok: true });
      expect(await press(f.admin, "admin", taskId, "approved")).toEqual({ ok: true, decision: "approved" });
    }
  });

  it("is refused to members, strangers and uploaders who are not the owner", async () => {
    const { taskId } = await waiting(f.approver);
    expect(await save(f.member, "member", taskId)).toEqual({ ok: false, reason: "forbidden" });
    expect(await save(f.member, "owner", taskId)).toEqual({ ok: false, reason: "forbidden" }); // the database refuses too
    expect(await save(f.stranger, "owner", taskId)).toEqual({ ok: false, reason: "not_found" });
    expect(await save(f.approver, "approver", taskId)).toEqual({ ok: false, reason: "own_invoice" });
    const own = await waiting(f.owner);
    expect(await save(f.owner, "owner", own.taskId)).toMatchObject({ ok: true });
  });

  it("lets either a correction or a decision through when both are about the same values", async () => {
    for (let round = 0; round < 3; round++) {
      const { taskId } = await waiting(f.member);
      const extractionId = (await getTask({ orgId: f.orgId, taskId }, deps(f.owner)))!.extractionId!;
      const [corrected, decided] = await Promise.all([
        save(f.approver, "approver", taskId, { extractionId }),
        press(f.admin, "admin", taskId, "approved", { extractionId }),
      ]);
      const after = await getTask({ orgId: f.orgId, taskId }, deps(f.owner));
      if (corrected.ok) {
        expect(decided).toEqual({ ok: false, reason: "stale_extraction" });
        expect(after).toMatchObject({ status: "pending", extractionId: corrected.extractionId });
      } else {
        expect(corrected).toEqual({ ok: false, reason: "already_decided" });
        expect(decided).toEqual({ ok: true, decision: "approved" });
        expect(after).toMatchObject({ status: "approved", extractionId });
      }
    }
  });

  it("keeps one of two corrections made at once, and refuses one that changes nothing", async () => {
    const { taskId } = await waiting(f.member);
    const both = await Promise.all([save(f.approver, "approver", taskId, { form: { total: "300" } }), save(f.admin, "admin", taskId, { form: { total: "400" } })]);
    // Side by side, one of them may also have seen the other's correction first.
    expect(both.filter((result) => result.ok).length).toBeGreaterThanOrEqual(1);
    for (const result of both) if (!result.ok) expect(result.reason).toBe("stale_extraction");
    const shown = (await getTask({ orgId: f.orgId, taskId }, deps(f.owner)))!.extractionId;
    expect(both.some((result) => result.ok && result.extractionId === shown)).toBe(true);
    expect(await save(f.owner, "owner", taskId, { form: { total: "500" } })).toMatchObject({ ok: true });
    expect(await save(f.owner, "owner", taskId, { form: { total: "500.0" } })).toEqual({ ok: false, reason: "nothing_changed" });
  });
});

describe("opening a rejected invoice again", () => {
  it("is for the owner alone, and the timeline keeps the reason", async () => {
    const { invoiceId, taskId } = await waiting(f.member);
    await press(f.owner, "owner", taskId, "rejected", { reason: "No" });
    await finishRun(invoiceId, "rejected");

    expect(await reopen({ invoiceId, reason: "Wrong click" }, "admin", deps(f.admin))).toEqual({ ok: false, reason: "forbidden" });
    expect(await reopen({ invoiceId, reason: "Wrong click" }, "owner", deps(f.owner))).toEqual({ ok: true });
    const timeline = await getTimeline({ invoiceId }, deps(f.member));
    expect(timeline.at(-1)).toMatchObject({ event: "reopened", note: "Wrong click" });
    expect(await reopen({ invoiceId, reason: "Again" }, "owner", deps(f.owner))).toEqual({ ok: false, reason: "not_reopenable" });
  });
});

describe("settings", () => {
  const form = { enabled: true, maxAmount: "500.50", dailyMaxAmount: "2000", currency: "EUR", minConfidence: "95", slaHours: "24" };
  it("start with the defaults, and are changed by admins and owners only", async () => {
    expect(await getSettings({ orgId: f.strangerOrgId }, deps(f.stranger))).toEqual({ enabled: false, maxMinor: 0, dailyMaxMinor: 0, currency: "USD", minConfidence: 0.9, slaHours: 48 });
    for (const [user, role] of [[f.approver, "approver"], [f.member, "member"], [f.stranger, "owner"]] as const) {
      expect(await saveSettings({ orgId: f.orgId, form }, role, deps(user))).toEqual({ ok: false, reason: "forbidden" });
      // The database refuses too, when the role is not what the person claims.
      expect(await saveSettings({ orgId: f.orgId, form }, "owner", deps(user))).toEqual({ ok: false, reason: "forbidden" });
    }
    expect(await saveSettings({ orgId: f.orgId, form }, "admin", deps(f.admin))).toEqual({ ok: true });
    expect(await getSettings({ orgId: f.orgId }, deps(f.member))).toEqual({ enabled: true, maxMinor: 50_050, dailyMaxMinor: 200_000, currency: "EUR", minConfidence: 0.95, slaHours: 24 });
    await expect(getSettings({ orgId: f.orgId }, deps(f.stranger))).rejects.toThrow(/forbidden/);
  });
});

describe("the day's limit of automatic approvals", () => {
  it("is not passed by two invoices that are judged at the same moment", async () => {
    const owner = await createTestUser("daily-limit");
    const org = await makeOrg(owner, "Daily limit");
    const form = { enabled: true, maxAmount: "100", dailyMaxAmount: "150", currency: "USD", minConfidence: "90", slaHours: "48" };
    expect(await saveSettings({ orgId: org.id, form }, "owner", deps(owner))).toEqual({ ok: true });
    const invoices = [];
    for (const name of ["one.pdf", "two.pdf"]) {
      const uploaded = await uploadInvoice({ orgId: org.id, file: { bytes: uniquePdf(), name } }, { repo: createInvoiceRepo(owner.client) });
      if (!uploaded.ok) throw new Error(`Could not upload: ${uploaded.reason}`);
      await readyToJudge(uploaded.invoiceId, { total: 10_000 });
      invoices.push(uploaded.invoiceId);
    }
    expect((await Promise.all(invoices.map(judgeSlowly))).sort()).toEqual(["auto_approve:", "needs_human:above_daily_limit"]);
  });
});
