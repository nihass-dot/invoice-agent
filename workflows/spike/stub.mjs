// A stand-in for the bridge and the agent service. It records every call, so the runner can check what happened.
import { createServer } from "node:http";

export function startStub(port) {
  const calls = [];
  const effects = new Map(); // idempotency key -> first answer, as the real ledger will do
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const step = request.url.slice(1);
    const body = raw ? JSON.parse(raw) : {};
    calls.push({ step, id: body.id, at: Date.now(), authorized: request.headers.authorization === "Bearer spike-secret" });
    const send = (status, answer) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(answer));
    };
    if (step === "read") return send(200, { route: body.id.includes("auto") ? "auto_approve" : "needs_human" });
    if (step === "finalize" && body.id.includes("fail")) return send(500, { code: "finalize_failed" });
    const key = `${body.id}:${step}`;
    if (!effects.has(key)) effects.set(key, { done: step });
    return send(200, effects.get(key));
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () =>
      resolve({
        steps: (id) => calls.filter((call) => call.id === id).map((call) => call.step),
        calls: (id) => calls.filter((call) => call.id === id),
        close: () => server.close(),
      }),
    );
  });
}
