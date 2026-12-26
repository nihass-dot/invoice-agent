import { z } from "zod";

/** The form's one-time submission key: a random UUID made in the browser at the first submit of an attempt. */
export const idempotencyKeySchema = z.uuid();
