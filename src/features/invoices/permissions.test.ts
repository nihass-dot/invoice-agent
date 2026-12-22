import { describe, expect, it } from "vitest";
import { canDeleteInvoice } from "./permissions";

describe("canDeleteInvoice", () => {
  it.each([
    ["owner", true],
    ["admin", true],
    ["approver", false],
    ["member", false],
  ] as const)("%s: %s", (role, allowed) => expect(canDeleteInvoice(role)).toBe(allowed));
});
