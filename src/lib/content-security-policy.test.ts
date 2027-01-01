import { describe, expect, it } from "vitest";
import nextConfig from "../../next.config";
import { contentSecurityPolicy } from "./content-security-policy";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split("; ").map((directive) => {
      const [name, ...sources] = directive.split(" ");
      return [name, sources];
    }),
  );
}

describe("content security policy", () => {
  const production = directives(contentSecurityPolicy({ development: false }));

  it("names no other site, no wildcard and no bare scheme except data: for images", () => {
    const allowed = new Set(["'self'", "'none'", "'unsafe-inline'"]);
    for (const [name, sources] of production) {
      const unexpected = sources.filter((source) => !allowed.has(source));
      expect(unexpected, name).toEqual(name === "img-src" ? ["data:"] : []);
    }
  });

  it("limits scripts, connections, images, fonts, forms, workers, frames and the base address", () => {
    expect(production.get("default-src")).toEqual(["'self'"]);
    for (const name of ["connect-src", "font-src", "form-action", "base-uri"]) expect(production.get(name), name).toEqual(["'self'"]);
    for (const name of ["worker-src", "frame-src", "object-src", "frame-ancestors"]) expect(production.get(name), name).toEqual(["'none'"]);
  });

  it("allows eval in development only", () => {
    expect(production.get("script-src")).not.toContain("'unsafe-eval'");
    expect(directives(contentSecurityPolicy({ development: true })).get("script-src")).toContain("'unsafe-eval'");
  });

  it("is sent with every page", async () => {
    const rules = await nextConfig.headers!();
    const everywhere = rules.find((rule) => rule.source === "/:path*");
    expect(everywhere?.headers).toContainEqual({
      key: "Content-Security-Policy",
      value: contentSecurityPolicy({ development: false }),
    });
  });
});
