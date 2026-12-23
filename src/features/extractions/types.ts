/** State shared between the extraction server action and its form (not a "use server" file). */
export type ExtractActionState =
  | { status: "idle" }
  | { status: "error"; message: string }
  /** `needs_review`: finished, but something looked wrong and a person should check it. */
  | { status: "done"; outcome: "succeeded" | "needs_review"; runId: string };

export const initialExtractActionState: ExtractActionState = { status: "idle" };
