// What the smoke test looks at. It only reads, so it may run against production.
import { connect } from "node:net";

export type Check = { name: string; ok: boolean };
type Look = {
  fetch?: typeof fetch;
  /** Whether something answers on this port. */
  answers?: (host: string, port: number) => Promise<boolean>;
};

// Ours, and the three of Coolify's dashboard that its domain makes unnecessary.
export const PRIVATE_PORTS = [3000, 8001, 7233, 5432, 6379, 8000, 6001, 6002];
const TIMEOUT_MS = 10_000;
const PORT_TIMEOUT_MS = 3_000;

export const isThisComputer = (url: URL) => ["localhost", "127.0.0.1"].includes(url.hostname);

const portAnswers = (host: string, port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = connect({ host, port, timeout: PORT_TIMEOUT_MS });
    const end = (answered: boolean) => {
      socket.destroy();
      resolve(answered);
    };
    socket.once("connect", () => end(true));
    socket.once("timeout", () => end(false));
    socket.once("error", () => end(false));
  });

/** The web app shows `sha`, works, and is the only thing that can be reached. The last part is for a real server only. */
export async function checkSite(site: URL, sha: string, { fetch: get = fetch, answers = portAnswers }: Look = {}): Promise<Check[]> {
  const ask = async (address: URL) => {
    try {
      const response = await get(address, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { status: response.status, body: await response.text(), headers: response.headers };
    } catch {
      return { status: 0, body: "", headers: new Headers() };
    }
  };
  const [home, signIn, health] = await Promise.all(["/", "/sign-in", "/healthz"].map((path) => ask(new URL(path, site))));
  const checks: Check[] = [
    { name: "the start page opens", ok: home.status === 200 },
    { name: `it is version ${sha}`, ok: home.body.includes(`data-dpl-id="${sha}"`) },
    { name: "the sign-in page opens", ok: signIn.status === 200 },
    { name: "the health check is fine", ok: health.status === 200 && health.body === '{"status":"ok"}' },
  ];
  if (isThisComputer(site)) return checks;

  const plain = new URL(site);
  plain.protocol = "http:";
  const redirect = await ask(plain);
  checks.push(
    { name: "the address is HTTPS", ok: site.protocol === "https:" },
    { name: "plain HTTP leads to HTTPS", ok: [301, 302, 307, 308].includes(redirect.status) && (redirect.headers.get("location") ?? "").startsWith("https://") },
  );
  const open = await Promise.all(PRIVATE_PORTS.map(async (port) => ({ port, answered: await answers(site.hostname, port) })));
  for (const { port, answered } of open) checks.push({ name: `port ${port} is closed`, ok: !answered });
  return checks;
}
