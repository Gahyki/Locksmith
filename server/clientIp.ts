import { isIP } from "node:net";
import { isValidIP, normalizeIP } from "@better-auth/core/utils/ip";

/** Better Auth reads the client only from this header, which the API sets after dropping any the request sent. */
export const CLIENT_IP_HEADER = "x-locksmith-client-ip";

/** IPv4 as written, IPv4-mapped IPv6 as IPv4, other IPv6 as 8 groups of 4 hex digits; null for anything else, a zone id included. */
export const canonicalIP = (value: string) =>
  isIP(value) !== 0 && isValidIP(value) && !value.includes("%") ? normalizeIP(value, { ipv6Subnet: 128 }) : null;

/**
 * The client as its subnet (an IPv6 address as its /64): the socket address when no proxy is trusted,
 * else the X-Forwarded-For entry `hops` from the right. Null when that entry is missing or not an address.
 */
export function clientSubnet(hops: number, socketAddress: string | undefined, forwardedFor: readonly string[] = []) {
  const picked = hops === 0 ? socketAddress : forwardedFor.join(",").split(",").at(-hops)?.replace(/^[ \t]+|[ \t]+$/g, "");
  const ip = picked === undefined ? null : canonicalIP(picked);
  return ip === null ? null : normalizeIP(ip, { ipv6Subnet: 64 });
}
