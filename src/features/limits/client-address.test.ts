import { describe, expect, it } from "vitest";
import { parseClientAddress } from "./client-address";

describe("parseClientAddress", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    [" 203.0.113.7 ", "203.0.113.7"],
    ["2001:DB8::1", "2001:db8::1"],
  ])("reads one public address (%j)", (header, address) => {
    expect(parseClientAddress(header)).toBe(address);
  });

  it.each([null, "", "unknown", "1.2.3.4, 203.0.113.7", "203.0.113.7:4711"])("does not guess from %j", (header) => {
    expect(parseClientAddress(header)).toBeNull();
  });

  it.each(["127.0.0.1", "10.0.1.5", "172.18.0.1", "192.168.1.1", "::1", "fd00::1", "::ffff:172.18.0.1"])(
    "ignores the internal address %s, which every visitor would share",
    (header) => {
      expect(parseClientAddress(header)).toBeNull();
    },
  );
});
