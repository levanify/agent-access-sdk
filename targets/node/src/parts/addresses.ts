/** Which addresses are on the internet, and which are private systems next to this server. */
import { BlockList, isIP } from "node:net";

/** IPv4 ranges that are not public, from the IANA special-purpose registry. */
const PRIVATE_IPV4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  // Looks public, but inside Azure it is the platform's own service, reachable from every machine.
  ["168.63.129.16", 32],
];

/** Networks that only have IPv6 reach public IPv4 hosts through this prefix. */
const NAT64 = "64:ff9b::";

const refused = new BlockList();
for (const [network, bits] of PRIVATE_IPV4) {
  refused.addSubnet(network, bits, "ipv4");
  refused.addSubnet(`${NAT64}${network}`, 96 + bits, "ipv6");
}
refused.addSubnet("2001::", 23, "ipv6"); // Teredo and other protocol assignments
refused.addSubnet("2001:db8::", 32, "ipv6"); // documentation
refused.addSubnet("2002::", 16, "ipv6"); // 6to4, which can wrap any IPv4 address
refused.addSubnet("3fff::", 20, "ipv6"); // documentation

/** Everything outside these is loopback, private, link-local, multicast, IPv4-mapped or unassigned. */
const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");
globalIpv6.addSubnet(NAT64, 96, "ipv6");

export function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return !refused.check(address, "ipv4");
  return version === 6 && globalIpv6.check(address, "ipv6") && !refused.check(address, "ipv6");
}
