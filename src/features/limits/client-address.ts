import { BlockList, isIP } from "node:net";

const internal = new BlockList();
for (const [network, prefix] of [["10.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16], ["127.0.0.0", 8]] as const) {
  internal.addSubnet(network, prefix, "ipv4");
}
internal.addSubnet("fc00::", 7, "ipv6");
internal.addAddress("::1", "ipv6");

/**
 * The visitor's address from the proxy's header, or null when it cannot identify one visitor: no value, a list (part of
 * it may be the visitor's own text), or an internal address (then the proxy itself does not see who is calling, and a
 * limit on it would stop everybody at once).
 */
export function parseClientAddress(headerValue: string | null): string | null {
  const address = headerValue?.trim().toLowerCase() ?? "";
  const version = isIP(address);
  if (version === 0) return null;
  return internal.check(address, version === 6 ? "ipv6" : "ipv4") ? null : address;
}
