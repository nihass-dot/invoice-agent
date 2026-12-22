/** State shared between the member server actions and their forms (not a "use server" file). */
export type MemberActionState =
  | { status: "idle" }
  | { status: "error"; message: string }
  | { status: "done" };

export const initialMemberActionState: MemberActionState = { status: "idle" };
