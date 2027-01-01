// Fills the local stack with one demo organization. Every step looks first and adds only what is missing, so it can run
// again at any time. It acts as the demo people, through the same services the web app uses.
import { createApprovalRepo } from "@/features/approvals/repo";
import { saveSettings } from "@/features/approvals/service";
import { createInvitationRepo } from "@/features/invitations/repo";
import { acceptInvitation, createInvitation } from "@/features/invitations/service";
import { createInvoiceQueryRepo, createInvoiceRepo } from "@/features/invoices/repo";
import { listInvoices, uploadInvoice } from "@/features/invoices/service";
import { createOrgRepo } from "@/features/organizations/repo";
import { createOrganization, listMyOrganizations, type OrgSummary } from "@/features/organizations/service";
import { DemoProblem } from "./env.ts";
import type { DemoPerson, SignIn } from "./people.ts";
import { DEMO_PLAN, DEMO_RULES, type DemoInvoice, type DemoPlan } from "./plan.ts";

export const APP_URL = "http://localhost:3000";
export const MAIL_URL = "http://127.0.0.1:54324";

export type SeedReport = {
  org: OrgSummary;
  people: { role: string; email: string; added: boolean }[];
  invoices: { fileName: string; route: DemoInvoice["route"]; added: boolean }[];
};

const membershipsOf = (person: DemoPerson) =>
  listMyOrganizations({ userId: person.userId }, { repo: createOrgRepo(person.client) });

async function findOrCreateOrg(owner: DemoPerson, name: string): Promise<OrgSummary> {
  const mine = (await membershipsOf(owner)).find(({ org, role }) => role === "owner" && org.name === name);
  if (mine) return mine.org;
  const created = await createOrganization({ name }, { repo: createOrgRepo(owner.client) });
  if (!created.ok) throw new DemoProblem(`Could not create the organization (${created.reason}).`);
  return created.org;
}

async function joinOrg(owner: DemoPerson, person: DemoPerson, orgId: string, email: string, role: "approver" | "member") {
  if ((await membershipsOf(person)).some(({ org }) => org.id === orgId)) return;
  const invited = await createInvitation({ orgId, email, role }, "owner", { repo: createInvitationRepo(owner.client), appUrl: APP_URL });
  if (!invited.ok) throw new DemoProblem(`Could not invite ${email} (${invited.reason}).`);
  const token = invited.link.split("/invite/")[1];
  const joined = await acceptInvitation({ token }, { repo: createInvitationRepo(person.client) });
  if (!joined.ok) throw new DemoProblem(`${email} could not join the organization (${joined.reason}).`);
}

async function invoiceNames(person: DemoPerson, orgId: string): Promise<Set<string>> {
  const repo = createInvoiceQueryRepo(person.client);
  const names = new Set<string>();
  for (let page = 1; ; page++) {
    const list = await listInvoices({ orgId, page }, { repo });
    for (const invoice of list.rows) names.add(invoice.fileName);
    if (!list.hasNext) return names;
  }
}

/** True when the invoice was added, false when the organization already has this very file. */
async function upload(member: DemoPerson, orgId: string, invoice: DemoInvoice): Promise<boolean> {
  const file = { bytes: invoice.bytes, name: invoice.fileName };
  const result = await uploadInvoice({ orgId, file }, { repo: createInvoiceRepo(member.client) });
  if (result.ok) return true;
  if (result.reason === "duplicate") return false;
  throw new DemoProblem(`Could not upload ${invoice.fileName} (${result.reason}).`);
}

export async function seedDemo(signIn: SignIn, plan: DemoPlan = DEMO_PLAN): Promise<SeedReport> {
  const { people } = plan;
  const owner = await signIn(people.owner);
  const approver = await signIn(people.approver);
  const member = await signIn(people.member);

  const org = await findOrCreateOrg(owner, plan.orgName);
  await joinOrg(owner, approver, org.id, people.approver, "approver");
  await joinOrg(owner, member, org.id, people.member, "member");

  const present = await invoiceNames(member, org.id);
  const invoices: SeedReport["invoices"] = [];
  // Only while there is no invoice, so that a later run does not undo what somebody changed on the settings page.
  if (present.size === 0) {
    const saved = await saveSettings({ orgId: org.id, form: DEMO_RULES }, "owner", { repo: createApprovalRepo(owner.client) });
    if (!saved.ok) throw new DemoProblem(`Could not save the approval settings (${saved.reason}).`);
  }
  for (const invoice of plan.invoices) {
    const added = !present.has(invoice.fileName) && (await upload(member, org.id, invoice));
    invoices.push({ fileName: invoice.fileName, route: invoice.route, added });
  }

  return {
    org,
    people: [
      { role: "owner", email: people.owner, added: owner.created },
      { role: "approver", email: people.approver, added: approver.created },
      { role: "member", email: people.member, added: member.created },
    ],
    invoices,
  };
}

/** What the command prints: names and addresses on this computer, never a key, token or sign-in link. */
export function formatReport({ org, people, invoices }: SeedReport): string[] {
  const mark = (added: boolean) => (added ? "added" : "already there");
  const nothingNew = ![...people, ...invoices].some(({ added }) => added);
  return [
    nothingNew ? "Everything was already there. Nothing was added." : "The demo is ready.",
    "",
    `Organization: ${org.name}`,
    ...people.map(({ role, email, added }) => `  ${role.padEnd(8)}  ${email}  (${mark(added)})`),
    "",
    "Invoices:",
    ...invoices.map(({ fileName, route, added }) => `  ${fileName.padEnd(18)}  ${route === "person" ? "for a person" : "automatic   "}  (${mark(added)})`),
    "",
    "To sign in (there are no passwords):",
    "  1. Start the app: npm run dev",
    `  2. Open ${APP_URL}/sign-in?next=/${org.slug} and type one of the addresses above.`,
    `  3. Open the newest mail at ${MAIL_URL} and use its link in the same browser window.`,
    "",
    'New invoices stay "Waiting to start" until the bridge, Temporal and the agent service run: see docs/demo.md.',
  ];
}
