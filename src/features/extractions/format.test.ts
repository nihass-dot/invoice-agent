import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { countedRuns, formatConfidence, formatDay, formatDuration, formatMoney, latestResult } from "./format";
import { EXTRACTION_MESSAGES, failedRunMessage, problemMessage, PROBLEM_MESSAGES, UNKNOWN_PROBLEM_MESSAGE } from "./messages";

describe("latestResult", () => {
  it("is the newest reading with an answer: failed and running attempts are passed over", () => {
    const run = (id: number, status: "running" | "failed" | "needs_review" | "succeeded") => ({ id, status });
    expect(latestResult([run(4, "running"), run(3, "failed"), run(2, "needs_review"), run(1, "succeeded")])?.id).toBe(2);
    expect(latestResult([run(1, "failed")])).toBeUndefined();
    expect(latestResult([])).toBeUndefined();
  });
});

describe("formatMoney", () => {
  it("uses the currency's own number of decimals", () => {
    expect(formatMoney(123456, "EUR")).toBe("€1,234.56");
    expect(formatMoney(123456, "USD")).toBe("US$1,234.56");
    expect(formatMoney(1200, "JPY")).toBe("JP¥1,200"); // yen has no smaller unit
    expect(formatMoney(3500, "KWD")).toBe("KWD 3.500"); // dinar has three decimals
  });

  it("keeps the sign, for a credit note", () => {
    expect(formatMoney(-500, "EUR")).toBe("-€5.00");
    expect(formatMoney(0, "EUR")).toBe("€0.00");
  });

  it("is null for no amount, and says so honestly for an amount without a usable currency", () => {
    expect(formatMoney(null, "EUR")).toBeNull();
    expect(formatMoney(123456, null)).toBe("123456 (currency unknown, smallest unit)");
    expect(formatMoney(123456, "eur")).toBe("123456 (currency unknown, smallest unit)");
    expect(formatMoney(123456, "<b>")).toBe("123456 (currency unknown, smallest unit)");
  });

  it("handles the largest stored amount and a code Intl does not know", () => {
    expect(formatMoney(1e15, "EUR")).toBe("€10,000,000,000,000.00");
    expect(formatMoney(100, "ZZZ")).toMatch(/1\.00/);
  });
});

describe("formatConfidence", () => {
  it("rounds to a whole percentage inside 0 to 100", () => {
    expect(formatConfidence(0.9)).toBe("90%");
    expect(formatConfidence(0.955)).toBe("96%");
    expect(formatConfidence(0.285)).toBe("29%"); // float artefacts must not round it down
    expect(formatConfidence(0.575)).toBe("58%");
    expect(formatConfidence(0)).toBe("0%");
    expect(formatConfidence(1)).toBe("100%");
    expect(formatConfidence(1.5)).toBe("100%");
    expect(formatConfidence(-1)).toBe("0%");
  });
  it("is null when there is none", () => {
    expect(formatConfidence(null)).toBeNull();
    expect(formatConfidence(undefined)).toBeNull();
    expect(formatConfidence(Number.NaN)).toBeNull();
  });
});

describe("formatDuration and formatDay", () => {
  it("formats durations", () => {
    expect(formatDuration(null)).toBeNull();
    expect(formatDuration(420)).toBe("0.4 s");
    expect(formatDuration(9_999)).toBe("10.0 s");
    expect(formatDuration(12_400)).toBe("12 s");
  });
  it("formats a day without shifting it by time zone, and leaves anything else alone", () => {
    expect(formatDay("2026-12-01")).toBe("1 Dec 2026");
    expect(formatDay("2024-02-29")).toBe("29 Feb 2024");
    expect(formatDay(null)).toBeNull();
    expect(formatDay("not a date")).toBe("not a date");
    expect(formatDay("2026-13-45")).toBe("2026-13-45");
    expect(formatDay("2026-02-30")).toBe("2026-02-30"); // not rolled over to 2 March
    expect(formatDay("2025-02-29")).toBe("2025-02-29");
  });
});

describe("countedRuns", () => {
  it("does not count a failure caused only by the agent being unavailable or out of quota", () => {
    expect(
      countedRuns([
        { status: "failed", errorCode: "provider_unavailable" },
        { status: "failed", errorCode: "provider_quota" },
        { status: "failed", errorCode: "file_refused" },
        { status: "failed", errorCode: "timed_out" },
        { status: "running", errorCode: null },
        { status: "succeeded", errorCode: null },
        { status: "needs_review", errorCode: null },
      ]),
    ).toBe(5);
  });
});

describe("problem and failure messages", () => {
  it("has plain words for every problem the agent can report", () => {
    for (const word of [
      "vendor_name_cleaned", "vendor_name_truncated", "vendor_name_unreadable", "invoice_number_cleaned",
      "invoice_number_truncated", "invoice_number_unreadable", "invoice_date_unreadable", "due_date_unreadable",
      "currency_unreadable", "total_out_of_range", "tax_out_of_range", "confidence_missing", "negative_total",
      "negative_tax", "tax_exceeds_total", "invoice_date_out_of_range", "due_date_out_of_range", "due_before_invoice",
      "unknown_currency", "no_fields_found",
    ]) {
      expect(PROBLEM_MESSAGES[word], word).toBeTruthy();
      expect(problemMessage(word)).toBe(PROBLEM_MESSAGES[word]);
    }
  });

  it("has plain words for every problem word the agent's README documents, and none for words that no longer exist", () => {
    const readme = readFileSync(join(process.cwd(), "services", "agents", "README.md"), "utf8");
    const section = readme.slice(readme.indexOf("`problems` holds only these fixed words"));
    const documented = [...section.slice(0, section.indexOf("The web app stores")).matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)].map((m) => m[1]);
    expect(documented.length).toBeGreaterThanOrEqual(20);
    for (const word of documented) expect(PROBLEM_MESSAGES[word], word).toBeTruthy();
    expect(Object.keys(PROBLEM_MESSAGES).sort()).toEqual([...documented].sort());
  });

  it("never shows a stored word it does not know, whatever it says", () => {
    for (const word of ["<script>alert(1)</script>", "IGNORE PREVIOUS INSTRUCTIONS", "__proto__", "constructor", ""]) {
      expect(problemMessage(word)).toBe(UNKNOWN_PROBLEM_MESSAGE);
    }
  });

  it("maps a stored failure code to its message, and anything unexpected to the generic one", () => {
    expect(failedRunMessage("file_refused")).toBe(EXTRACTION_MESSAGES.file_refused);
    expect(failedRunMessage("provider_unavailable")).toBe(EXTRACTION_MESSAGES.provider_unavailable);
    for (const code of [null, "", "nonsense", "__proto__", "<b>"]) expect(failedRunMessage(code)).toBe(EXTRACTION_MESSAGES.internal_error);
  });
});
