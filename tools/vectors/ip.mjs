// The client-IP strings of the contract: strict literals, canonical() and subnet(), and the address
// trustProxyHops picks from X-Forwarded-For. Expected values for contract/vectors/ip-normalize.json.

const V4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
const GROUP = /^[0-9A-Fa-f]{1,4}$/;

/** @param {string} text */
const isV4 = (text) => V4.test(text);

/**
 * The eight 16-bit groups of an IPv6 literal, or null. A trailing dotted IPv4 counts as two groups.
 * @param {string} text
 * @returns {number[] | null}
 */
function v6Groups(text) {
  if (text.length === 0 || text.length > 45 || !text.includes(":")) return null;
  let body = text;
  /** @type {number[] | null} */
  let tail = null;
  const lastColon = body.lastIndexOf(":");
  const last = body.slice(lastColon + 1);
  if (last.includes(".")) {
    if (!isV4(last)) return null;
    const b = last.split(".").map(Number);
    tail = [(b[0] << 8) | b[1], (b[2] << 8) | b[3]];
    body = `${body.slice(0, lastColon + 1)}0:0`;
  }
  const halves = body.split("::");
  if (halves.length > 2) return null;
  /** @param {string} part */
  const groups = (part) => {
    if (part === "") return [];
    const items = part.split(":");
    return items.every((item) => GROUP.test(item)) ? items.map((item) => Number.parseInt(item, 16)) : null;
  };
  const left = groups(halves[0]);
  if (left === null) return null;
  /** @type {number[]} */
  let out;
  if (halves.length === 2) {
    const right = groups(halves[1]);
    if (right === null || left.length + right.length > 7) return null;
    out = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  } else {
    if (left.length !== 8) return null;
    out = left;
  }
  if (tail !== null) {
    out[6] = tail[0];
    out[7] = tail[1];
  }
  return out;
}

/**
 * IPv4 as written; IPv4-mapped IPv6 as IPv4; other IPv6 as eight lowercase zero-padded groups; else null.
 * @param {string} text
 * @returns {string | null}
 */
export function canonical(text) {
  if (isV4(text)) return text;
  const groups = v6Groups(text);
  if (groups === null) return null;
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) {
    return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  }
  return groups.map((group) => group.toString(16).padStart(4, "0")).join(":");
}

/**
 * A canonical address with IPv6 masked to /64, for limiter keys, log buckets and session rows.
 * @param {string} ip
 */
export function subnet(ip) {
  const groups = v6Groups(ip);
  if (groups === null) return ip;
  return groups.map((group, index) => (index < 4 ? group : 0).toString(16).padStart(4, "0")).join(":");
}

/**
 * The client address for `hops`: the socket's at 0, else the hops-th X-Forwarded-For entry from the right.
 * Header lines are joined with commas; entries are trimmed of spaces and tabs only.
 * @param {{ hops: number, socket?: string | null, forwardedFor?: string[] }} request
 * @returns {string | null}
 */
export function clientAddress({ hops, socket = null, forwardedFor = [] }) {
  if (hops === 0) return socket === null ? null : canonical(socket);
  if (forwardedFor.length === 0) return null;
  const entries = forwardedFor.join(",").split(",").map((entry) => entry.replace(/^[ \t]+|[ \t]+$/g, ""));
  if (entries.length < hops) return null;
  return canonical(entries[entries.length - hops]);
}
