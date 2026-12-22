import { cache } from "react";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createAuthRepo } from "./repo";
import { getCurrentUser as getCurrentUserFromService } from "./service";

/**
 * The verified signed-in user for this request, or null. Deduplicated per request, so layouts and
 * pages can both call it. Not a "use server" file: server actions are public endpoints, and this
 * is only meant to be called from Server Components.
 */
export const getCurrentUser = cache(async () => {
  const supabase = await createSupabaseServerClient();
  return getCurrentUserFromService({ repo: createAuthRepo(supabase) });
});
