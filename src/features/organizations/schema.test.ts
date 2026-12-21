import { describe, expect, it } from "vitest";
import { createOrgSchema, orgSlugSchema } from "./schema";

describe("createOrgSchema", () => {
  it("accepts names of 2 to 60 characters and trims them", () => {
    expect(createOrgSchema.parse({ name: "  Acme  " })).toEqual({ name: "Acme" });
    expect(createOrgSchema.safeParse({ name: "ab" }).success).toBe(true);
    expect(createOrgSchema.safeParse({ name: "a".repeat(60) }).success).toBe(true);
  });

  it("rejects names that are too short or too long once trimmed", () => {
    for (const name of ["", " ", "a", "  a  ", "a".repeat(61)]) {
      expect(createOrgSchema.safeParse({ name }).success, JSON.stringify(name)).toBe(false);
    }
  });

  it("counts characters the way Postgres does, not UTF-16 units", () => {
    // 31 emoji are 62 UTF-16 units but 31 characters: valid. 61 characters are not.
    expect(createOrgSchema.safeParse({ name: "🏢".repeat(31) }).success).toBe(true);
    expect(createOrgSchema.safeParse({ name: "🏢".repeat(61) }).success).toBe(false);
  });

  it("rejects non-string input", () => {
    for (const name of [null, undefined, 42, {}, ["Acme"]]) {
      expect(createOrgSchema.safeParse({ name }).success).toBe(false);
    }
  });
});

describe("orgSlugSchema", () => {
  it("accepts slugs the database can generate", () => {
    for (const slug of ["acme", "acme-corp", "a1-b2-c3", "workspace-1a2b3c"]) {
      expect(orgSlugSchema.safeParse(slug).success, slug).toBe(true);
    }
  });

  it("rejects anything else, so odd URL segments never reach the database", () => {
    for (const slug of ["", "Acme", "-acme", "acme-", "a--b", "a b", "a/b", "../x", "a".repeat(49), "%2e"]) {
      expect(orgSlugSchema.safeParse(slug).success, slug).toBe(false);
    }
  });
});
