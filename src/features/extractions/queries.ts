import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createExtractionQueryRepo } from "./repo";
import { listExtractions } from "./service";

/** An invoice's readings, newest first (members only, enforced by `list_extractions`). Server Components only. */
export async function getInvoiceExtractions(invoiceId: string) {
  const supabase = await createSupabaseServerClient();
  return listExtractions({ invoiceId }, { repo: createExtractionQueryRepo(supabase) });
}
