import assert from "node:assert/strict";
import { test } from "node:test";
import { getBodyRefusal, MAX_BODY_BYTES, readJsonBody } from "../../src/http/body.js";

const JSON_TYPE = { "content-type": "application/json" };

/** A POST as the adapter builds it from the wire: the body's length in Content-Length unless headers say otherwise. */
function post(body: string | Uint8Array | null, headers: Record<string, string> = JSON_TYPE) {
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  const length = bytes === null || "transfer-encoding" in headers ? {} : { "content-length": String(bytes.byteLength) };
  return new Request("https://acme.example/api/auth/sign-in/email", { method: "POST", headers: { ...length, ...headers }, body: bytes, duplex: "half" } as RequestInit);
}

const codeOf = async (request: Request) => {
  const read = await readJsonBody(request);
  return "refused" in read ? read.refused.code : read.body;
};

test("a GET may carry Content-Length 0 and nothing else: a longer or unreadable length, or any Transfer-Encoding, is BODY_NOT_ALLOWED", () => {
  assert.equal(getBodyRefusal(new Headers()), undefined);
  assert.equal(getBodyRefusal(new Headers({ "content-length": "0" })), undefined);
  const refused: Record<string, string>[] = [{ "content-length": "1" }, { "content-length": "abc" }, { "content-length": "-0" }, { "transfer-encoding": "chunked" }, { "transfer-encoding": "identity", "content-length": "0" }];
  for (const headers of refused) {
    assert.equal(getBodyRefusal(new Headers(headers))?.code, "BODY_NOT_ALLOWED", JSON.stringify(headers));
  }
});

test("a POST with neither Content-Length nor Transfer-Encoding has no body and reads as {}, whatever its type", async () => {
  assert.deepEqual(await codeOf(post(null, {})), {});
  assert.deepEqual(await codeOf(post(null, { "content-type": "text/plain" })), {});
});

test("a declared body needs application/json, at most with charset=utf-8, even when empty; an empty one reads as {}", async () => {
  assert.deepEqual(await codeOf(post("")), {});
  for (const type of ["application/json", "Application/JSON", "application/json; charset=utf-8", "application/json;charset=UTF-8", 'application/json; charset="utf-8"']) {
    assert.deepEqual(await codeOf(post('{"a":1}', { "content-type": type })), { a: 1 }, type);
  }
  assert.equal(await codeOf(post("", {})), "UNSUPPORTED_MEDIA_TYPE");
  for (const type of ["text/plain", "application/jsonx", "application/ld+json", "application/json; charset=latin1", "application/json; boundary=x", "application/json; charset", "application/json, text/plain"]) {
    assert.equal(await codeOf(post("", { "content-type": type })), "UNSUPPORTED_MEDIA_TYPE", type);
  }
});

test("a body encoded other than identity is UNSUPPORTED_MEDIA_TYPE", async () => {
  assert.deepEqual(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": "identity" })), {});
  assert.deepEqual(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": " Identity " })), {});
  assert.equal(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": "gzip" })), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": "identity, gzip" })), "UNSUPPORTED_MEDIA_TYPE");
});

test("more than 10240 bytes is BODY_TOO_LARGE: from Content-Length before any read, or counted as the body streams", async () => {
  assert.equal(MAX_BODY_BYTES, 10240);
  const fits = `{"a":"${"x".repeat(MAX_BODY_BYTES - 8)}"}`;
  assert.equal(Buffer.byteLength(fits), MAX_BODY_BYTES);
  assert.equal(((await codeOf(post(fits))) as { a: string }).a.length, MAX_BODY_BYTES - 8);
  const over = `${fits} `;
  assert.equal(await codeOf(post(over)), "BODY_TOO_LARGE");
  const declared = post("{}", { ...JSON_TYPE, "content-length": "10241" });
  assert.equal(await codeOf(declared), "BODY_TOO_LARGE");
  assert.equal(declared.bodyUsed, false);
  assert.equal(await codeOf(post(over, { ...JSON_TYPE, "transfer-encoding": "chunked" })), "BODY_TOO_LARGE");
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(4096));
    },
  });
  const streamed = new Request("https://acme.example/x", { method: "POST", headers: { ...JSON_TYPE, "transfer-encoding": "chunked" }, body: endless, duplex: "half" } as RequestInit);
  assert.equal(await codeOf(streamed), "BODY_TOO_LARGE");
  assert.ok(pulled <= 4, `${pulled} chunks read`);
});

test("bytes that aren't strict UTF-8, a BOM, or text that isn't one strict JSON object is INVALID_JSON", async () => {
  for (const body of [
    Uint8Array.of(0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d),
    Uint8Array.of(0x7b, 0x22, 0x61, 0x22, 0x3a, 0x22, 0xed, 0xa0, 0x80, 0x22, 0x7d),
    Uint8Array.of(0xef, 0xbb, 0xbf, 0x7b, 0x7d),
    " ",
    "[]",
    '{"a":1,"a":2}',
    "{} {}",
    `${'{"a":'.repeat(8)}{}${"}".repeat(8)}`,
  ]) {
    assert.equal(await codeOf(post(body)), "INVALID_JSON", String(body));
  }
  assert.deepEqual(await codeOf(post('{"name":"Ånne ✓"}')), { name: "Ånne ✓" });
});

test("the checks run in order: type, encoding, size, then JSON", async () => {
  const huge = "x".repeat(20000);
  assert.equal((await readJsonBody(post(huge, { "content-type": "text/plain", "content-encoding": "gzip" })) as { refused: { message: string } }).refused.message, "Content-Type must be application/json.");
  assert.equal(await codeOf(post(huge, { ...JSON_TYPE, "content-encoding": "gzip" })), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(post(huge)), "BODY_TOO_LARGE");
});

test("a body that was already read is a mistake in the caller, not an answer", async () => {
  const request = post("{}");
  await request.text();
  await assert.rejects(readJsonBody(request), TypeError);
});
