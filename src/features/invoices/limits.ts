/** Largest file we accept (spec 002 rule 3). Its own file so browser code can import it (file.ts uses node:crypto). */
export const MAX_INVOICE_BYTES = 4 * 1024 * 1024;

/** Invoices per page in the list (spec 002 rule 10). The database function uses the same number. */
export const PAGE_SIZE = 25;
