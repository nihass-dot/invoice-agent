import type { CorrectionField, SettingsField } from "./schema";

/** State shared between the server actions and their forms (not a "use server" file). */
export type DecisionActionState =
  | { status: "idle" }
  | { status: "error"; message: string; field?: "reason" }
  | { status: "done"; decision: "approved" | "rejected" };
export const initialDecisionState: DecisionActionState = { status: "idle" };

/** Asking the workflow for another reading. `asked` is also the answer when the same request is already waiting. */
export type ReadingRequestState = { status: "idle" } | { status: "error"; message: string } | { status: "asked"; message: string };
export const initialReadingRequestState: ReadingRequestState = { status: "idle" };

export type ReopenState = { status: "idle" } | { status: "error"; message: string } | { status: "done" };
export const initialReopenState: ReopenState = { status: "idle" };

/** `extractionId` is the correction that was saved, so that a second one is a new result. */
export type CorrectionActionState =
  | { status: "idle" }
  | { status: "error"; message: string; fields: Partial<Record<CorrectionField, string>> }
  | { status: "done"; extractionId: string };
export const initialCorrectionState: CorrectionActionState = { status: "idle" };

export type SettingsActionState =
  | { status: "idle" }
  | { status: "error"; message: string; fields: Partial<Record<SettingsField, string>> }
  | { status: "done" };
export const initialSettingsState: SettingsActionState = { status: "idle" };
