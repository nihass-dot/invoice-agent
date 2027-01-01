import { afterEach, describe, expect, it, vi } from "vitest";
import { createPing } from "../src/ping.ts";

afterEach(() => vi.unstubAllGlobals());

describe("the ping to an outside monitor", () => {
  it("is sent at most once a minute, and a monitor that cannot be reached is ignored", async () => {
    const fetch = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetch);
    let now = 0;
    const ping = createPing("https://monitor.example/abc", 60_000, () => now);
    ping();
    now = 59_999;
    ping();
    expect(fetch).toHaveBeenCalledTimes(1);
    now = 60_000;
    ping();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[0]).toBe("https://monitor.example/abc");
    await new Promise((resolve) => setImmediate(resolve)); // an unhandled rejection would fail the run
  });
});
