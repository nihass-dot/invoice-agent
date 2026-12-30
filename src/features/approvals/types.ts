import type { SettingsField } from "./schema";

/** State shared between the server actions and their forms (not a "use server" file). */
export type DecisionActionState =
  | { status: "idle" }
  | { status: "error"; message: string; field?: "reason" }
  | { status: "done"; decision: "approved" | "rejected" };
export const initialDecisionState: DecisionActionState = { status: "idle" };

export type SettingsActionState =
  | { status: "idle" }
  | { status: "error"; message: string; fields: Partial<Record<SettingsField, string>> }
  | { status: "done" };
export const initialSettingsState: SettingsActionState = { status: "idle" };
