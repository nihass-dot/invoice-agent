// Tells an outside monitor that the bridge is working (for example a free Healthchecks.io check, which sends an email
// when the calls stop). It sends nothing but the request itself. The address is a secret and is never written anywhere.
const TIMEOUT_MS = 10_000;

/** Call after every good round; a request is sent at most once in `everyMs`. Never throws and never waits. */
export function createPing(url: string, everyMs = 60_000, now: () => number = Date.now): () => void {
  let last = -Infinity;
  return () => {
    if (now() - last < everyMs) return;
    last = now();
    void fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) }).then(
      (answer) => answer.body?.cancel(),
      () => {}, // a monitor that cannot be reached must not stop the work
    );
  };
}
