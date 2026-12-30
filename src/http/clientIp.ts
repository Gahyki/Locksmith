// The client's address (CONTRACT.md, Wire conventions: Client IP; vectors/ip-normalize.json). The parser is
// Locksmith's own, since new URL() writes IPv6 bracketed and compressed.

/** IPv4 as the URL standard writes it out: four numbers 0-255, no leading zero. */
export const IPV4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
const GROUP = /^[0-9A-Fa-f]{1,4}$/;

/** The eight 16-bit groups of an IPv6 literal, or undefined. A trailing dotted IPv4 counts as two groups. */
function v6Groups(text: string): number[] | undefined {
  if (text.length === 0 || text.length > 45 || !text.includes(":")) return undefined;
  let body = text;
  let tail: [number, number] | undefined;
  const lastColon = body.lastIndexOf(":");
  const last = body.slice(lastColon + 1);
  if (last.includes(".")) {
    if (!IPV4.test(last)) return undefined;
    const [a, b, c, d] = last.split(".").map(Number);
    tail = [(a << 8) | b, (c << 8) | d];
    body = `${body.slice(0, lastColon + 1)}0:0`;
  }
  const halves = body.split("::");
  if (halves.length > 2) return undefined;
  const groups = (part: string) => {
    if (part === "") return [];
    const items = part.split(":");
    return items.every((item) => GROUP.test(item)) ? items.map((item) => Number.parseInt(item, 16)) : undefined;
  };
  const left = groups(halves[0]);
  if (left === undefined) return undefined;
  let out: number[];
  if (halves.length === 2) {
    const right = groups(halves[1]);
    if (right === undefined || left.length + right.length > 7) return undefined;
    out = [...left, ...Array<number>(8 - left.length - right.length).fill(0), ...right];
  } else {
    if (left.length !== 8) return undefined;
    out = left;
  }
  if (tail !== undefined) [out[6], out[7]] = tail;
  return out;
}

const hex4 = (group: number) => group.toString(16).padStart(4, "0");

/** IPv4 as written; IPv4-mapped IPv6 as IPv4; any other IPv6 as 8 lowercase groups of 4; else null (a zone id too). */
export function canonicalIp(text: string): string | null {
  if (IPV4.test(text)) return text;
  const groups = v6Groups(text);
  if (groups === undefined) return null;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  }
  return groups.map(hex4).join(":");
}

/** A canonical address with IPv6 masked to /64. */
export function subnetIp(ip: string) {
  const groups = v6Groups(ip);
  return groups === undefined ? ip : groups.map((group, index) => hex4(index < 4 ? group : 0)).join(":");
}

/** The address part of rateLimit keys and log buckets: the subnet, or no-trusted-ip without an address. */
export const ipKeyPart = (client: string | null) => (client === null ? "no-trusted-ip" : subnetIp(client));

/** The hops-th entry from the right of X-Forwarded-For (its lines joined with commas), each trimmed of spaces and tabs. */
export function forwardedClient(forwardedFor: string, hops: number): string | null {
  const entries = forwardedFor.split(",").map((entry) => entry.replace(/^[ \t]+|[ \t]+$/g, ""));
  return entries.length < hops ? null : canonicalIp(entries[entries.length - hops]);
}

/**
 * Reads the client's canonical address: with hops 0 the socket's, else forwardedClient. With hops ≥ 1, a request
 * without X-Forwarded-For warns at most once a minute.
 */
export function clientIpReader(hops: number, warn: (line: string) => void, now: () => number = Date.now) {
  if (!Number.isSafeInteger(hops) || hops < 0) throw new RangeError("hops is a whole number");
  let warnedAt = Number.NEGATIVE_INFINITY;
  return (headers: Headers, socketAddress: string | null | undefined): string | null => {
    if (hops === 0) return socketAddress ? canonicalIp(socketAddress) : null;
    const forwardedFor = headers.get("x-forwarded-for");
    if (forwardedFor !== null) return forwardedClient(forwardedFor, hops);
    const at = now();
    if (at - warnedAt >= 60_000) {
      warnedAt = at;
      warn(`Locksmith: request without X-Forwarded-For while trustProxyHops=${hops}`);
    }
    return null;
  };
}
