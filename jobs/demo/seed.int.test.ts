import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createInvoiceQueryRepo } from "@/features/invoices/repo";
import { listInvoices } from "@/features/invoices/service";
import type { Database } from "@/lib/db/database.types";
import { readStack } from "./env.ts";
import { createSignIn, type DemoPerson, type SignIn } from "./people.ts";
import { DEMO_PLAN, type DemoPlan } from "./plan.ts";
import { seedDemo, type SeedReport } from "./seed.ts";

// Issue #27: the demo seed against the local stack, twice. It uses its own organization and people, so a demo that
// somebody has in the same database is left alone, and removes them afterwards: no work stays behind for the bridge.

const tag = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const plan: DemoPlan = {
  ...DEMO_PLAN,
  orgName: `Demo seed ${tag}`,
  people: {
    owner: `demo-owner-${tag}@example.com`,
    approver: `demo-approver-${tag}@example.com`,
    member: `demo-member-${tag}@example.com`,
  },
};

let admin: SupabaseClient<Database>;
const people = new Map<string, DemoPerson>();
let first: SeedReport;
let second: SeedReport;

beforeAll(async () => {
  const stack = await readStack();
  admin = createClient<Database>(stack.url, stack.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const real = createSignIn(stack);
  const signIn: SignIn = async (email) => {
    const person = await real(email);
    people.set(email, person);
    return person;
  };
  first = await seedDemo(signIn, plan);
  second = await seedDemo(signIn, plan);
});

afterAll(async () => {
  if (!admin) return;
  const orgs = await admin.from("organizations").select("id").eq("name", plan.orgName);
  expect(orgs.error).toBeNull();
  for (const { id } of orgs.data ?? []) {
    const files = await admin.storage.from("invoices").list(id);
    expect(files.error).toBeNull();
    const names = (files.data ?? []).map((file) => `${id}/${file.name}`);
    // The organization first: its rows go with it, and the files are then nobody's.
    expect((await admin.from("organizations").delete().eq("id", id)).error).toBeNull();
    if (names.length > 0) expect((await admin.storage.from("invoices").remove(names)).error).toBeNull();
  }
  for (const { userId } of people.values()) expect((await admin.auth.admin.deleteUser(userId)).error).toBeNull();
});

describe("the demo seed", () => {
  it("adds everything the first time and nothing the second time", () => {
    expect([...first.people, ...first.invoices].map(({ added }) => added)).toEqual(Array(7).fill(true));
    expect([...second.people, ...second.invoices].map(({ added }) => added)).toEqual(Array(7).fill(false));
    expect(second.org).toEqual(first.org);
  });

  it("makes one organization with one person in each role", async () => {
    const owner = people.get(plan.people.owner)!;
    const { data, error } = await owner.client.from("memberships").select("user_id, role").eq("org_id", first.org.id);
    expect(error).toBeNull();
    expect(new Map(data!.map((row) => [row.user_id, row.role]))).toEqual(
      new Map([
        [owner.userId, "owner"],
        [people.get(plan.people.approver)!.userId, "approver"],
        [people.get(plan.people.member)!.userId, "member"],
      ]),
    );
    expect(data).toHaveLength(3);
  });

  it("uploads each invoice once, as the member, and queues it for approval with automatic approval on", async () => {
    const member = people.get(plan.people.member)!;
    const list = await listInvoices({ orgId: first.org.id, page: 1 }, { repo: createInvoiceQueryRepo(member.client) });
    expect(list.rows.map(({ fileName }) => fileName).sort()).toEqual(plan.invoices.map(({ fileName }) => fileName).sort());
    expect(new Set(list.rows.map(({ uploaderEmail }) => uploaderEmail))).toEqual(new Set([plan.people.member]));

    const { data, error } = await member.client
      .from("approval_runs")
      .select("invoice_id, auto_approve_enabled, auto_approve_max_minor, auto_approve_daily_max_minor, currency")
      .eq("org_id", first.org.id);
    expect(error).toBeNull();
    expect(data).toHaveLength(plan.invoices.length);
    for (const { fileName } of plan.invoices) {
      const run = data!.find(({ invoice_id }) => invoice_id === list.rows.find((row) => row.fileName === fileName)!.id);
      expect(run, fileName).toMatchObject({ auto_approve_enabled: true, auto_approve_max_minor: 150_000, auto_approve_daily_max_minor: 1_500_000, currency: "EUR" });
    }
  });
});
