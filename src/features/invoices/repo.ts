import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";
import type { InvoiceDeleteRepo, InvoiceDetail, InvoiceQueryRepo, InvoiceRepo, InvoiceStatus, InvoiceSummary } from "./service";

const BUCKET = "invoices";

/** The only place in the invoices feature that talks to Supabase (database and Storage). */
export function createInvoiceRepo(supabase: SupabaseClient<Database>): InvoiceRepo {
  return {
    async createPending(input) {
      const { data, error } = await supabase.rpc("create_invoice", {
        org: input.orgId,
        invoice_file_name: input.fileName,
        invoice_content_type: input.contentType,
        invoice_size_bytes: input.sizeBytes,
        invoice_sha256: input.sha256,
      });
      // The database reports its rule as the error message (a stable code) and, for a duplicate, the
      // first invoice's id as the error detail.
      if (error) return { ok: false, code: error.message, detail: error.details || null };
      const row = data?.[0];
      if (!row) return { ok: false, code: "no_result", detail: null };
      return { ok: true, invoiceId: row.invoice_id, path: row.storage_path };
    },

    async storeFile(path, bytes, contentType) {
      // No upsert: a stored file is never overwritten.
      const { error } = await supabase.storage.from(BUCKET).upload(path, bytes, { contentType, upsert: false });
      return { error: error ? { message: error.message } : null };
    },

    async finish(invoiceId) {
      const { error } = await supabase.rpc("finish_invoice_upload", { invoice: invoiceId });
      return { error: error ? { message: error.message } : null };
    },

    async removeFile(path) {
      const { data, error } = await supabase.storage.from(BUCKET).remove([path]);
      if (error) return { removed: false, error: { message: error.message } };
      return { removed: data.length > 0, error: null };
    },

    async abort(invoiceId) {
      const { error } = await supabase.rpc("abort_invoice_upload", { invoice: invoiceId });
      return { error: error ? { message: error.message } : null };
    },
  };
}

/** Reads (list and detail). Both database functions return finished invoices the caller may see, nothing else. */
export function createInvoiceQueryRepo(supabase: SupabaseClient<Database>): InvoiceQueryRepo {
  return {
    async list(orgId, page) {
      const { data, error } = await supabase.rpc("list_invoices", { org: orgId, page_number: page });
      if (error) throw new Error(`Could not load invoices: ${error.message}`);
      const rows: InvoiceSummary[] = data.map((row) => ({
        id: row.invoice_id,
        fileName: row.file_name,
        contentType: row.content_type,
        sizeBytes: row.size_bytes,
        uploaderEmail: row.uploader_email,
        uploadedAt: row.uploaded_at,
        status: row.status as InvoiceStatus, // neither function returns a pending upload
      }));
      return { rows, total: Number(data[0]?.total_count ?? 0) };
    },

    async find(invoiceId) {
      const { data, error } = await supabase.rpc("get_invoice", { invoice: invoiceId });
      if (error) throw new Error(`Could not load the invoice: ${error.message}`);
      const row = data[0];
      if (!row) return null;
      const invoice: InvoiceDetail = {
        id: row.invoice_id,
        orgId: row.org_id,
        fileName: row.file_name,
        contentType: row.content_type,
        sizeBytes: row.size_bytes,
        sha256: row.content_sha256,
        uploaderEmail: row.uploader_email,
        uploadedAt: row.uploaded_at,
        status: row.status as InvoiceStatus, // neither function returns a pending upload
      };
      return invoice;
    },

    async signDownload(path, fileName, seconds) {
      const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(path, seconds);
      if (error || !data) return null;
      // A `download` parameter makes Storage answer with Content-Disposition: attachment (the browser saves the
      // file instead of displaying it inside our site) under this name. Set it here rather than through the
      // client's `download` option: that option encodes the name twice, so a name with accents or non-Latin
      // letters would be saved as literal "%C3%A9" sequences.
      const url = new URL(data.signedUrl);
      url.searchParams.set("download", fileName);
      return { url: url.toString() };
    },
  };
}

/** Deleting: the row through `delete_invoice`, then the file through the Storage API (never SQL). */
export function createInvoiceDeleteRepo(supabase: SupabaseClient<Database>): InvoiceDeleteRepo {
  const reads = createInvoiceQueryRepo(supabase);
  const writes = createInvoiceRepo(supabase);
  return {
    find: reads.find,
    removeFile: writes.removeFile,
    async fileExists(path) {
      const { data, error } = await supabase.storage.from(BUCKET).exists(path);
      return error ? null : data;
    },
    async deleteRow(invoiceId) {
      const { error } = await supabase.rpc("delete_invoice", { invoice: invoiceId });
      return { error: error ? { message: error.message } : null };
    },
  };
}
