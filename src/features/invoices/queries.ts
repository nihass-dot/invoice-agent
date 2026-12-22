import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createInvoiceQueryRepo } from "./repo";
import { getInvoice, listInvoices } from "./service";

/** One page of an organization's invoices (members only, enforced by `list_invoices`). Server Components only. */
export async function getInvoicePage(orgId: string, page: unknown) {
  const supabase = await createSupabaseServerClient();
  return listInvoices({ orgId, page }, { repo: createInvoiceQueryRepo(supabase) });
}

/** One invoice, or null when the caller cannot see it. Server Components and actions only. */
export async function getInvoiceById(invoiceId: string) {
  const supabase = await createSupabaseServerClient();
  return getInvoice({ invoiceId }, { repo: createInvoiceQueryRepo(supabase) });
}
