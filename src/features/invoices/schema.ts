import { z } from "zod";

export const orgIdSchema = z.uuid();
export const invoiceIdSchema = z.uuid();

/** A list page number from the URL: a whole number from 1 (anything else becomes page 1). */
export const pageSchema = z.coerce.number().int().min(1).max(10000).catch(1);

/** What an upload needs besides the file itself. The file is inspected by `file.ts`, not by Zod. */
export const uploadInputSchema = z.object({ orgId: orgIdSchema });
