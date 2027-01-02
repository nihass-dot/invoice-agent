// What the containers of `deploy/local.ts` are called.
export const PROJECT = "approval-desk-local";

/** There is one container of each part. */
export const container = (part: string) => `${PROJECT}-${part}-1`;
