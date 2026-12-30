import assert from "node:assert/strict";
import { isIP } from "node:net";
import { test } from "node:test";
import { canonicalIp, clientIpReader, ipKeyPart } from "../../src/http/clientIp.js";
import { OWNER_ENV, read, started } from "../helpers/config.js";

const xff = (...lines: string[]) => {
  const headers = new Headers();
  for (const line of lines) headers.append("x-forwarded-for", line);
  return headers;
};

test("hops 0 takes the socket address and never reads X-Forwarded-For", () => {
  const warnings: string[] = [];
  const read0 = clientIpReader(0, (line) => warnings.push(line));
  assert.equal(read0(xff("198.51.100.1"), "203.0.113.7"), "203.0.113.7");
  assert.equal(read0(xff("198.51.100.1"), undefined), null);
  assert.equal(read0(new Headers(), "::ffff:192.0.2.1"), "192.0.2.1");
  assert.equal(read0(new Headers(), "fe80::1%eth0"), null);
  assert.deepEqual(warnings, []);
});

test("hops N takes the Nth entry from the right, so a client can't pick its own by adding entries on the left", () => {
  const read1 = clientIpReader(1, () => {});
  assert.equal(read1(xff("6.6.6.6, 198.51.100.1"), "203.0.113.7"), "198.51.100.1");
  assert.equal(read1(xff("6.6.6.6", "198.51.100.1"), "203.0.113.7"), "198.51.100.1");
  assert.equal(read1(xff("2001:DB8::1"), undefined), "2001:0db8:0000:0000:0000:0000:0000:0001");
  assert.equal(clientIpReader(2, () => {})(xff("6.6.6.6, 198.51.100.1, 203.0.113.9"), undefined), "198.51.100.1");
  assert.equal(clientIpReader(4, () => {})(xff("6.6.6.6, 198.51.100.1, 203.0.113.9"), undefined), null);
  assert.equal(read1(xff("not-an-ip"), "203.0.113.7"), null);
});

test("with hops ≥ 1, a request without X-Forwarded-For has no address and warns at most once a minute", () => {
  const warnings: string[] = [];
  let now = 1_000_000;
  const read2 = clientIpReader(2, (line) => warnings.push(line), () => now);
  assert.equal(read2(new Headers(), "203.0.113.7"), null);
  now += 59_999;
  read2(new Headers(), "203.0.113.7");
  read2(xff("198.51.100.1"), "203.0.113.7");
  assert.deepEqual(warnings, ["Locksmith: request without X-Forwarded-For while trustProxyHops=2"]);
  now += 1;
  read2(new Headers(), "203.0.113.7");
  assert.equal(warnings.length, 2);
  assert.throws(() => clientIpReader(-1, () => {}), RangeError);
  assert.throws(() => clientIpReader(1.5, () => {}), RangeError);
});

test("trustProxyHops auto reads X-Forwarded-For only when VERCEL is set, and keys without an address are no-trusted-ip", () => {
  const request = xff("198.51.100.1");
  const readFor = (env: Record<string, string>) => clientIpReader(started(read({ siteName: "Acme" }, { ...OWNER_ENV, ...env })).settings.network.hops, () => {});
  assert.equal(readFor({ VERCEL: "1" })(request, "203.0.113.7"), "198.51.100.1");
  assert.equal(readFor({})(request, "203.0.113.7"), "203.0.113.7");
  assert.equal(readFor({ VERCEL: "" })(request, "203.0.113.7"), "203.0.113.7");
  assert.equal(ipKeyPart(null), "no-trusted-ip");
  assert.equal(ipKeyPart("2001:0db8:0001:0002:0003:0004:0005:0006"), "2001:0db8:0001:0002:0000:0000:0000:0000");
  assert.equal(ipKeyPart("192.0.2.1"), "192.0.2.1");
});

test("the parser is strict where the vectors don't reach: the IPv4 tail, what :: stands for, and the mapped prefix", () => {
  for (const text of ["::ffff:192.0.2.256", "::ffff:192.0.2.01", "::ffff:1.2.3.4.5", "1:2:3:4::5:6:7:8"]) assert.equal(canonicalIp(text), null, text);
  assert.equal(canonicalIp("::ffff:c000:201"), "192.0.2.1");
  assert.equal(canonicalIp("::1:ffff:c000:201"), "0000:0000:0000:0000:0001:ffff:c000:0201");
  assert.equal(canonicalIp("1::ffff:192.0.2.1"), "0001:0000:0000:0000:0000:ffff:c000:0201");
  assert.equal(canonicalIp("2001:db8::ffff:c000:201"), "2001:0db8:0000:0000:0000:ffff:c000:0201");
});

test("an X-Forwarded-For entry is trimmed of spaces and tabs only", () => {
  const read2 = clientIpReader(2, () => {});
  assert.equal(read2(xff("6.6.6.6, \t198.51.100.1\t ,203.0.113.9"), undefined), "198.51.100.1");
  for (const entry of ["\u00a0198.51.100.1", "198.51.100.1\v"]) assert.equal(read2(xff(`${entry},203.0.113.9`), undefined), null, JSON.stringify(entry));
});

/** The canonical form, from Node's isIP and the URL parser's own IPv6 reading. */
function canonicalByUrl(text: string) {
  if (isIP(text) === 4) return text;
  const host = new URL(`http://[${text}]/`).hostname.slice(1, -1);
  const [left, right] = host.split("::").map((half) => (half === "" ? [] : half.split(":")));
  const groups = (right === undefined ? left : [...left, ...Array<string>(8 - left.length - right.length).fill("0"), ...right]).map((group) => Number.parseInt(group, 16));
  if (groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff) return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
  return groups.map((group) => group.toString(16).padStart(4, "0")).join(":");
}

test("canonicalIp agrees with Node's isIP and the URL parser on generated addresses", () => {
  let seed = 0x9e3779b9;
  const random = (n: number) => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return Math.floor(((seed >>> 0) / 2 ** 32) * n);
  };
  const pick = <T>(items: readonly T[]) => items[random(items.length)];
  let valid = 0;
  for (let index = 0; index < 20_000; index += 1) {
    const groups = Array.from({ length: random(10) }, () => pick(["0", "00", "0000", "1", "ffff", "FFFF", "c000", "201", "db8", "12345", "g1"]));
    // An empty group joins as "::": two times in three, and now and then a second one.
    if (random(3) > 0) groups.splice(random(groups.length + 1), 0, "");
    if (random(10) === 0) groups.splice(random(groups.length + 1), 0, "");
    let text = groups.join(":").replace(/^:(?!:)/, "::").replace(/(?<!:):$/, "::");
    if (random(3) === 0) text += `${text === "" || text.endsWith(":") ? "" : ":"}${Array.from({ length: pick([3, 4, 4, 5]) }, () => pick(["0", "1", "01", "192", "255", "256"])).join(".")}`;
    if (isIP(text) === 0) {
      assert.equal(canonicalIp(text), null, text);
      continue;
    }
    valid += 1;
    assert.equal(canonicalIp(text), canonicalByUrl(text), text);
  }
  assert.ok(valid > 2000, `${valid} valid addresses`);
});
