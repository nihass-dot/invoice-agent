import { describe, expect, it } from "vitest";
import { createDb, FUNCTION_NAMES, type FunctionName } from "../src/db.ts";
import { INVOICE, ORG, READING, REF, RUN, uuid } from "./helpers.ts";

const KEY = "service-key-value";
const ids = { run: RUN, invoice: INVOICE };

function dbWith(respond: (url: string, init: RequestInit) => Response | Promise<Response>, timeoutMs?: number) {
  const seen: { url: string; init: RequestInit }[] = [];
  const send = (async (input: URL | RequestInfo, init: RequestInit = {}) => {
    seen.push({ url: String(input), init });
    return respond(String(input), init);
  }) as typeof fetch;
  return { db: createDb({ url: "http://db.internal", serviceRoleKey: KEY, fetch: send, timeoutMs }), seen };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const refusal = (message: string, code = "P0001", status = 400) => json({ code, message, details: null, hint: null }, status);
const failure = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => null, (e: unknown) => e);
  return error && { ...(error as object), text: String((error as Error).message) };
};

describe("the allowlist", () => {
  it("is exactly the worker's functions", () => {
    expect([...FUNCTION_NAMES].sort()).toEqual([
      "wf_active_runs", "wf_claim_outbox", "wf_claim_reminders", "wf_create_task", "wf_escalate", "wf_evaluate_rules", "wf_expire", "wf_fail_extraction", "wf_finalize",
      "wf_ledger", "wf_mark_delivered", "wf_mark_reminder", "wf_note", "wf_record_extraction", "wf_run_state", "wf_start_extraction", "wf_start_run",
    ]);
  });

  it.each(["decide_approval", "cleanup_release_upload", "enqueue_approval_run", "wf_", "WF_LEDGER", "wf_ledger ", "constructor", "toString", "__proto__", ""])(
    "refuses %j before anything is sent",
    async (name) => {
      const { db, seen } = dbWith(() => json(null));
      expect(await failure(db.call(name as FunctionName, {} as never))).toMatchObject({ code: "not_allowed", retryable: false });
      expect(seen).toEqual([]);
    },
  );

  it("offers nothing but the call and the download", () => {
    expect(Object.keys(dbWith(() => json(null)).db).sort()).toEqual(["call", "downloadInvoice"]);
  });
});

describe("a call", () => {
  it("goes to that function with its arguments, refuses redirects and ends in time", async () => {
    const { db, seen } = dbWith(() => json(uuid(9)));
    expect(await db.call("wf_ledger", { ...ids, entry_kind: "hold" })).toBe(uuid(9));
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe("http://db.internal/rest/v1/rpc/wf_ledger");
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({ ...ids, entry_kind: "hold" });
    expect(seen[0]!.init.redirect).toBe("error");
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    [refusal("not_found"), "not_found", false],
    [refusal("already_finished"), "already_finished", false],
    [refusal("not_due"), "not_due", true],
    [refusal("run_in_progress"), "run_in_progress", true],
    [refusal("Some text about Acme Ltd"), "refused", false],
    [refusal("null value in column", "23502", 400), "refused", false],
    [refusal("duplicate key value", "23505", 409), "refused", false],
    [json({ message: "Invalid API key" }, 401), "misconfigured", true],
    [json({ message: "Slow down" }, 429), "unavailable", true],
    [refusal("Could not connect with the database", "PGRST001", 503), "unavailable", true],
    [refusal("Could not query the database for the schema cache", "PGRST002", 503), "unavailable", true],
    [refusal("Timed out acquiring connection from connection pool", "PGRST003", 504), "unavailable", true],
    [refusal("permission denied for function wf_ledger", "42501", 403), "misconfigured", true],
    [refusal("Could not find the function", "PGRST202", 404), "misconfigured", true],
    [refusal("deadlock detected", "40P01", 500), "unavailable", true],
    [new Response("<html>bad gateway</html>", { status: 502 }), "unavailable", true],
  ])("turns a refusal into a fixed word (%#: %s)", async (response, code, retryable) => {
    const { db } = dbWith(() => response);
    expect(await failure(db.call("wf_expire", ids))).toMatchObject({ code, retryable, text: code });
  });

  it("says unavailable when the database cannot be reached or does not answer", async () => {
    const down = dbWith(() => Promise.reject(new TypeError("fetch failed")));
    expect(await failure(down.db.call("wf_expire", ids))).toMatchObject({ code: "unavailable", retryable: true });
    const silent = dbWith((_url, init) => new Promise((_resolve, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason))), 20);
    expect(await failure(silent.db.call("wf_expire", ids))).toMatchObject({ code: "unavailable", retryable: true });
  });

  it.each([
    ["wf_expire", "gone"],
    ["wf_ledger", "not an id"],
    ["wf_start_run", []],
    ["wf_start_run", [{ run_status: "running", sla_seconds: 0 }]],
    ["wf_evaluate_rules", [{ decision: "maybe", reasons: [] }]],
    ["wf_evaluate_rules", [{ decision: "needs_human", reasons: ["Text from an invoice"] }]],
  ] as const)("refuses an answer of the wrong shape from %s", async (name, body) => {
    const { db } = dbWith(() => json(body));
    expect(await failure(db.call(name, ids as never))).toMatchObject({ code: "unexpected_answer", retryable: true });
  });
});

describe("the one file", () => {
  it("is fetched by the two ids", async () => {
    const { db, seen } = dbWith(() => new Response(new Uint8Array([1, 2, 3])));
    expect(await db.downloadInvoice({ orgId: ORG, invoiceId: INVOICE })).toEqual(new Uint8Array([1, 2, 3]));
    expect(seen.map((call) => new URL(call.url).pathname)).toEqual([`/storage/v1/object/invoices/${ORG}/${INVOICE}`]);
    expect(seen[0]!.init.redirect).toBe("error");
  });

  it.each(["", "../other", `${INVOICE}/../x`, "*"])("cannot be anything else (%j)", async (invoiceId) => {
    const { db, seen } = dbWith(() => new Response("x"));
    expect(await failure(db.downloadInvoice({ orgId: ORG, invoiceId }))).toMatchObject({ code: "not_allowed" });
    expect(await failure(db.downloadInvoice({ orgId: invoiceId, invoiceId: REF.invoiceId }))).toMatchObject({ code: "not_allowed" });
    expect(seen).toEqual([]);
  });

  it("is null when missing, and unavailable when storage is down", async () => {
    const missing = dbWith(() => json({ statusCode: "404", error: "not_found", message: "Object not found" }, 400));
    expect(await missing.db.downloadInvoice({ orgId: ORG, invoiceId: READING })).toBeNull();
    for (const body of [
      { statusCode: "404", error: "Bucket not found", message: "Bucket not found" },
      { statusCode: "403", error: "Unauthorized", message: "jwt expired" },
    ]) {
      const wrong = dbWith(() => json(body, 400));
      expect(await failure(wrong.db.downloadInvoice({ orgId: ORG, invoiceId: READING }))).toMatchObject({ code: "misconfigured", retryable: true });
    }
    const behind = dbWith(() => json({ statusCode: "500", error: "Internal", message: "x" }, 400));
    expect(await failure(behind.db.downloadInvoice({ orgId: ORG, invoiceId: READING }))).toMatchObject({ code: "unavailable", retryable: true });
    const down = dbWith(() => json({ message: "x" }, 503));
    expect(await failure(down.db.downloadInvoice({ orgId: ORG, invoiceId: READING }))).toMatchObject({ code: "unavailable", retryable: true });
    const away = dbWith(() => Promise.reject(new TypeError("fetch failed")));
    expect(await failure(away.db.downloadInvoice({ orgId: ORG, invoiceId: READING }))).toMatchObject({ code: "unavailable", retryable: true });
  });
});
