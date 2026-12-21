/** State shared between the sign-in server action and its form. Kept out of the "use server" file. */
export type SignInState =
  | { status: "idle" }
  | { status: "sent"; email: string }
  | { status: "error"; message: string };

export const initialSignInState: SignInState = { status: "idle" };
