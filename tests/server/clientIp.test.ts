import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { canonicalIP, clientSubnet } from "../../server/clientIp.js";

const vector = JSON.parse(await readFile(new URL("../../contract/vectors/ip-normalize.json", import.meta.url), "utf8"));

test("canonical and subnet forms match the contract's vectors, as a socket address", () => {
  for (const { input, canonical, subnet } of vector.addresses) {
    assert.equal(canonicalIP(input), canonical, input);
    assert.equal(clientSubnet(0, input), subnet, input);
  }
});

test("the client is the socket address with no trusted proxy, else the hops-th X-Forwarded-For entry from the right, as the vectors key it", () => {
  for (const { hops, socket, forwardedFor, key } of vector.forwarded) {
    const client = clientSubnet(hops, socket ?? undefined, forwardedFor);
    assert.equal(`${client ?? "no-trusted-ip"}|/sign-in/email`, key, JSON.stringify({ hops, socket, forwardedFor }));
  }
});

test("an X-Forwarded-For entry is trimmed of spaces and tabs only, and with no header there is no client", () => {
  assert.equal(clientSubnet(1, "127.0.0.1", [" \t2001:db8:1:2::9\t "]), "2001:0db8:0001:0002:0000:0000:0000:0000");
  assert.equal(clientSubnet(1, "127.0.0.1", ["\n192.0.2.1"]), null);
  assert.equal(clientSubnet(1, "127.0.0.1"), null);
  assert.equal(clientSubnet(0, undefined, ["192.0.2.1"]), null);
});
