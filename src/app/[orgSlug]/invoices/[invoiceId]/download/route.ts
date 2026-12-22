import { NextResponse, type NextRequest } from "next/server";
import { getCurrentUser } from "@/features/auth/queries";
import { getInvoiceDownload } from "@/features/invoices/queries";
import { getMembershipForSlug } from "@/features/organizations/queries";
import { getEnv } from "@/lib/env";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

const notFound = () => new NextResponse("Not found", { status: 404, headers: NO_STORE });

/**
 * Download an invoice's original file: checks who is asking, then redirects to a signed link that works for 60
 * seconds and forces a download. The link is created per click and never rendered into a page, so copying the
 * page address shares nothing. A person outside the organization, an unknown id and another organization's id all
 * get the same 404.
 */
export async function GET(request: NextRequest, ctx: RouteContext<"/[orgSlug]/invoices/[invoiceId]/download">) {
  // Read the request BEFORE touching env or cookies: with Cache Components a handler that has not read request
  // data yet is prerendered at build time, where neither exists.
  const path = request.nextUrl.pathname;
  const { orgSlug, invoiceId } = await ctx.params;

  if (!(await getCurrentUser())) {
    const url = new URL("/sign-in", new URL(getEnv().NEXT_PUBLIC_APP_URL).origin);
    url.searchParams.set("next", path);
    return NextResponse.redirect(url, { headers: NO_STORE });
  }

  const membership = await getMembershipForSlug(orgSlug);
  if (!membership) return notFound();

  const link = await getInvoiceDownload(membership.org.id, invoiceId);
  if (!link.ok) {
    return link.reason === "not_found"
      ? notFound()
      : new NextResponse("The file could not be prepared. Please try again shortly.", { status: 503, headers: NO_STORE });
  }
  return NextResponse.redirect(link.url, { headers: NO_STORE });
}
