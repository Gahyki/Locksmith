import assert from "node:assert/strict";
import { test } from "node:test";
import { clientIpReader, ipKeyPart } from "../../src/http/clientIp.js";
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
