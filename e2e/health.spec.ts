import { expect, test } from "@playwright/test";

test("the health check is open without signing in, and nothing below it is", async ({ request }) => {
  const health = await request.get("/healthz");
  expect(health.status()).toBe(200);
  expect(await health.json()).toEqual({ status: "ok" });
  expect(health.headers()["cache-control"]).toBe("no-store");

  const below = await request.get("/healthz/more", { maxRedirects: 0 });
  expect(below.status()).toBe(307);
});
