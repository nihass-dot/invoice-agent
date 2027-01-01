import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/features/auth/queries";
import { getInvoiceDownload } from "@/features/invoices/queries";
import { getMembershipForUser } from "@/features/organizations/queries";
import { logEvent } from "@/lib/log";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

const notFound = () => new NextResponse("Not found", { status: 404, headers: NO_STORE });

/**
 * Download an invoice's original file: checks who is asking, then redirects to a signed link that works for 60
 * seconds and forces a download. The link is created per click and never rendered into a page, so copying the
 * page address shares nothing. A person outside the organization, an unknown id and another organization's id all
 * get the same 404.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[orgSlug]/invoices/[invoiceId]/download">) {
  // Read the request BEFORE touching cookies: with Cache Components a handler that has not read request data yet is
  // prerendered at build time, where there are none.
  const path = request.nextUrl.pathname;
  const { orgSlug, invoiceId } = await ctx.params;

  // One question to the auth server per click: the membership lookup below takes this verified user.
  const user = await getCurrentUser();
  if (!user) {
    // A relative address: the browser keeps the origin it used (issue #20), and the server's own host name,
    // for example 0.0.0.0 in a container, cannot leak into it.
    const location = `/sign-in?${new URLSearchParams({ next: path })}`;
    return new NextResponse(null, { status: 307, headers: { ...NO_STORE, Location: location } });
  }

  const membership = await getMembershipForUser(orgSlug, user.id);
  if (!membership) return notFound();

  const link = await getInvoiceDownload(membership.org.id, invoiceId);
  if (!link.ok) {
    if (link.reason === "not_found") return notFound();
    // Which step failed and for which invoice; never the link (the logger drops anything that is not an id).
    logEvent("download_link_failed", { stage: link.stage, org: membership.org.id, invoice: invoiceId });
    return new NextResponse("The file could not be prepared. Please try again shortly.", { status: 503, headers: NO_STORE });
  }
  return NextResponse.redirect(link.url, { headers: NO_STORE });
}
