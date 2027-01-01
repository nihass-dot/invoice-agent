import { createClient } from "redis";
import { getServerEnv } from "@/lib/env";
import { logEvent } from "@/lib/log";
import { STORE_TIMEOUT_MS, type LimitedAction, type SignInAction } from "./policy";
import type { LimitStore } from "./service";

type Redis = ReturnType<typeof createClient>;

/** Rejects when `work` takes longer than the store's time budget, so a slow Redis cannot hold a request up. */
function timed<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("redis_timeout")), STORE_TIMEOUT_MS);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error("redis_error"));
      },
    );
  });
}

/** The Redis implementation of the limits' store. The only place in the limits feature that talks to Redis. */
export function createRedisLimitStore(connect: () => Promise<Redis>): LimitStore {
  return {
    async hit(key, windowMs, now, member) {
      const client = await timed(connect());
      // One round trip: drop hits older than the window, add this one, count, and let the key expire with the window.
      const replies = await timed(
        client
          .multi()
          .zRemRangeByScore(key, 0, now - windowMs)
          .zAdd(key, { score: now, value: member })
          .zCard(key)
          .pExpire(key, windowMs)
          .exec(),
      );
      const count = Number(replies[2]);
      if (!Number.isFinite(count)) throw new Error("redis_bad_reply");
      return count;
    },
    async claim(key, value, ttlMs) {
      const client = await timed(connect());
      const reply = await timed(client.set(key, value, { condition: "NX", expiration: { type: "PX", value: ttlMs } }));
      return reply === "OK";
    },
    async get(key) {
      const client = await timed(connect());
      const value = await timed(client.get(key));
      return typeof value === "string" ? value : null;
    },
    async put(key, value, ttlMs) {
      const client = await timed(connect());
      await timed(client.set(key, value, { expiration: { type: "PX", value: ttlMs } }));
    },
    async remove(key) {
      const client = await timed(connect());
      await timed(client.del(key));
    },
  };
}

/** After a failed connection, Redis is not tried again for this long: requests go ahead at once (fail open). */
export const RETRY_AFTER_MS = 30_000;

/**
 * Connects to `url` once and reuses the connection. Errors are swallowed here (no logging of connection details) and
 * surface as failed store calls, which fail open. A first connection that fails gives up quickly, and for the next
 * 30 seconds every call fails at once instead of waiting, so a Redis outage adds no delay to requests. Once connected,
 * a dropped connection is retried in the background, and commands fail at once meanwhile (no offline queue).
 */
export function redisConnector(url: string, now: () => number = Date.now): () => Promise<Redis> {
  let pending: Promise<Redis> | null = null;
  let failedAt = -Infinity;
  return () => {
    if (!pending && now() - failedAt < RETRY_AFTER_MS) return Promise.reject(new Error("redis_recently_unreachable"));
    pending ??= (async () => {
      let connected = false;
      const client = createClient({
        url,
        disableOfflineQueue: true,
        socket: {
          connectTimeout: STORE_TIMEOUT_MS,
          // Before the first connection: no retries (the caller fails open). After it: retry with a capped delay.
          reconnectStrategy: (retries: number) => (connected ? Math.min(retries * 200, 2_000) : new Error("redis_connect_failed")),
        },
      });
      client.on("error", () => undefined);
      try {
        await client.connect();
        connected = true;
        return client;
      } catch (error) {
        pending = null;
        failedAt = now();
        client.destroy();
        throw error instanceof Error ? error : new Error("redis_connect_failed");
      }
    })();
    return pending;
  };
}

let shared: LimitStore | null | undefined;

/** The app's limit store, or null when `REDIS_URL` is not set (then nothing is rate limited). Server code only. */
export function getLimitStore(): LimitStore | null {
  if (shared === undefined) {
    const url = getServerEnv().REDIS_URL;
    shared = url ? createRedisLimitStore(redisConnector(url)) : null;
  }
  return shared;
}

/** The header that holds the visitor's address, or null when the operator has not named one (then it is not trusted). */
export function getClientAddressHeader(): string | null {
  return getServerEnv().CLIENT_ADDRESS_HEADER ?? null;
}

/** Logged when Redis fails and a request goes ahead without a limit check (spec 008 rule 4). */
export function reportUnavailable(action: LimitedAction | SignInAction): void {
  logEvent("rate_limit_unavailable", { action });
}
