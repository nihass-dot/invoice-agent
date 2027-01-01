import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { amountText } from "@/features/approvals/format";
import { canEditSettings } from "@/features/approvals/permissions";
import { getApprovalSettings } from "@/features/approvals/queries";
import { formatConfidence, formatMoney } from "@/features/extractions/format";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { Reveal } from "../../../reveal";
import { SettingsForm } from "./settings-form";

export const metadata: Metadata = { title: "Approval settings" };

export default function ApprovalSettingsPage({ params }: PageProps<"/[orgSlug]/settings/approvals">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">Approval settings</h1>
      <Suspense fallback={<p className="text-muted">Loading...</p>}>
        <Settings params={params} />
      </Suspense>
    </main>
  );
}

async function Settings({ params }: Pick<PageProps<"/[orgSlug]/settings/approvals">, "params">) {
  const { orgSlug } = await params;
  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) notFound();
  const settings = await getApprovalSettings(membership.org.id);

  if (!canEditSettings(membership.role)) {
    const rows = [
      ["Automatic approval", settings.enabled ? "On" : "Off"],
      ["Up to", formatMoney(settings.maxMinor, settings.currency)],
      ["In a day, at most", formatMoney(settings.dailyMaxMinor, settings.currency)],
      ["Lowest confidence", formatConfidence(settings.minConfidence)],
      ["Time to decide", `${settings.slaHours} hours`],
    ];
    return (
      <Reveal className="flex flex-col gap-4">
        <dl className="card grid grid-cols-[max-content_1fr] gap-x-6 gap-y-3 text-sm" data-testid="settings-read-only">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt className="text-muted">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm text-muted">Only owners and admins can change these settings.</p>
      </Reveal>
    );
  }

  return (
    <Reveal>
      <SettingsForm
        orgSlug={membership.org.slug}
        enabled={settings.enabled}
        maxAmount={amountText(settings.maxMinor, settings.currency)}
        dailyMaxAmount={amountText(settings.dailyMaxMinor, settings.currency)}
        currency={settings.currency}
        minConfidence={Math.round(settings.minConfidence * 100)}
        slaHours={settings.slaHours}
      />
    </Reveal>
  );
}
