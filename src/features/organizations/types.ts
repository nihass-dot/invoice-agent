/** State shared between the create-organization action and its form (not a "use server" file). */
export type CreateOrgState =
  | { status: "idle" }
  | { status: "error"; message: string };

export const initialCreateOrgState: CreateOrgState = { status: "idle" };
