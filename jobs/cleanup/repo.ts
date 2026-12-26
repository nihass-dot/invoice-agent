// Spec 007: the only place the cleanup job talks to Supabase. The client it is given uses the service-role key,
// which exists only in this job's environment (never in the web app).
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import type { Database } from "../../src/lib/db/database.types.ts";
import type { Candidate, CleanupRepo } from "./core.ts";

const BUCKET = "invoices";

// The database's answer is checked at this boundary, like every other input.
const candidateSchema = z.object({
  kind: z.enum(["stale_upload", "orphan_file", "org_deleted_file"]),
  org_id: z.guid().nullable(),
  invoice_id: z.guid().nullable(),
  object_name: z.string().min(1).nullable(),
});

const interval = (hours: number) => `${hours} hours`;

export function createCleanupRepo(supabase: SupabaseClient<Database>): CleanupRepo {
  return {
    async candidates(graceHours) {
      const { data, error } = await supabase.rpc("cleanup_candidates", { older_than: interval(graceHours) });
      if (error) throw new Error(`cleanup_candidates: ${error.code ?? "error"}`);
      return z
        .array(candidateSchema)
        .parse(data ?? [])
        .map(
          (row): Candidate => ({
            kind: row.kind,
            orgId: row.org_id,
            invoiceId: row.invoice_id,
            objectName: row.object_name,
          }),
        );
    },

    async removeFile(objectName) {
      const { data, error } = await supabase.storage.from(BUCKET).remove([objectName]);
      if (error) throw new Error("remove failed");
      return (data ?? []).some((object) => object.name === objectName);
    },

    async releaseUpload(invoiceId, graceHours) {
      const { data, error } = await supabase.rpc("cleanup_release_upload", {
        invoice: invoiceId,
        older_than: interval(graceHours),
      });
      if (error) throw new Error(`cleanup_release_upload: ${error.code ?? "error"}`);
      return data === true;
    },
  };
}
