/** State shared between the invoice server actions and their forms (not a "use server" file). */
export type UploadActionState =
  | { status: "idle" }
  | { status: "error"; message: string }
  /** `invoiceId` is the invoice that already has this content, or null while it is still uploading. */
  | { status: "duplicate"; message: string; invoiceId: string | null }
  | { status: "done"; invoiceId: string };

export const initialUploadActionState: UploadActionState = { status: "idle" };

export type DeleteActionState = { status: "idle" } | { status: "error"; message: string };

export const initialDeleteActionState: DeleteActionState = { status: "idle" };
