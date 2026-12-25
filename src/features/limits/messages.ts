import type { LimitCheck } from "./service";

/** Plain words for a refused request (spec 008 rule 5). Never names the limit's numbers or other people. */
export function rateLimitMessage(action: "upload" | "extraction", check: Exclude<LimitCheck, { ok: true }>): string {
  const what = action === "upload" ? "uploads" : "readings";
  return check.scope === "user"
    ? `You have started a lot of ${what} in the last minute. Wait a minute, then try again.`
    : `Your organization has started a lot of ${what} in the last minute. Wait a minute, then try again.`;
}

export const IN_PROGRESS_MESSAGE: Record<"upload" | "extraction", string> = {
  upload: "This upload is already being processed. Check the invoice list in a moment.",
  extraction: "This reading is already running. Check the history below in a moment.",
};
