import { invoiceIdSchema } from "./schema";

export type ExtractionRun = {
  id: string;
  invoiceId: string;
  status: "running" | "succeeded" | "needs_review" | "failed";
  startedAt: string;
  finishedAt: string | null;
  requestedBy: string | null;
  /** `person`: not a reading but a correction, and `correctedFrom` names the values it was made from (null: none were read). */
  recordedBy: "member" | "workflow" | "person";
  correctedFrom: string | null;
  errorCode: string | null;
  vendorName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string | null;
  totalMinor: number | null;
  taxMinor: number | null;
  confidence: Record<string, number>;
  overallConfidence: number | null;
  problems: string[];
  model: string | null;
  promptVersion: string | null;
  provider: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  durationMs: number | null;
  usedVision: boolean | null;
};

export interface ExtractionQueryRepo {
  /** The invoice's runs, newest first, for members only (an empty list otherwise). Throws on database errors. */
  list(invoiceId: string): Promise<ExtractionRun[]>;
}

/** An invoice's runs, newest first. A bad id or someone else's invoice gives an empty list, like a missing one. */
export async function listExtractions(
  input: { invoiceId: unknown },
  deps: { repo: ExtractionQueryRepo },
): Promise<ExtractionRun[]> {
  const id = invoiceIdSchema.safeParse(input.invoiceId);
  return id.success ? deps.repo.list(id.data) : [];
}
