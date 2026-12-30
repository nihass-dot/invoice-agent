import { describe, expect, it } from "vitest";
import { canDeleteInvoice, isDeletable } from "./permissions";

describe("canDeleteInvoice", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["approver", false],
    ["member", false],
  ] as const)("%s: %s", (role, allowed) => expect(canDeleteInvoice(role)).toBe(allowed));
});

describe("isDeletable", () => {
  it.each([
    ["uploaded", true],
    ["processing", false],
    ["awaiting_approval", false],
    ["approved", false],
    ["rejected", false],
    ["needs_attention", false],
  ] as const)("%s: %s", (status, allowed) => expect(isDeletable(status)).toBe(allowed));
});
