/** State shared between the sign-in server action and its form. Kept out of the "use server" file. */
export type SignInState =
  | { status: "idle" }
  | { status: "sent"; email: string }
  | { status: "error"; message: string };

/** State of the two ways to finish: typing the code, or pressing the button on the link's page. Success redirects. */
export type VerifySignInState = { status: "idle" } | { status: "error"; message: string };

export const initialVerifySignInState: VerifySignInState = { status: "idle" };

export const initialSignInState: SignInState = { status: "idle" };
