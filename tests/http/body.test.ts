import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyOnGetRefusal, MAX_BODY_BYTES, readJsonBody } from "../../src/http/body.js";

const JSON_TYPE = { "content-type": "application/json" };

/** A POST as the adapter builds it from the wire: the body's length in Content-Length unless headers say otherwise. */
function post(body: string | Uint8Array | null, headers: Record<string, string> = JSON_TYPE) {
  const bytes = typeof body === "string" ? Buffer.from(body) : body;
  const length = bytes === null || "transfer-encoding" in headers ? {} : { "content-length": String(bytes.byteLength) };
  return new Request("https://acme.example/api/auth/sign-in/email", { method: "POST", headers: { ...length, ...headers }, body: bytes, duplex: "half" } as RequestInit);
}

/** A POST as HTTP/2 may hand it over: a body stream of these chunks, with neither Content-Length nor Transfer-Encoding. */
function unframed(chunks: (string | Uint8Array)[], headers: Record<string, string> = JSON_TYPE) {
  const request = new Request("https://acme.example/api/auth/sign-in/email", { method: "POST", headers, body: streamOf(chunks), duplex: "half" } as RequestInit);
  assert.ok(!request.headers.has("content-length") && !request.headers.has("transfer-encoding"));
  return request;
}

function streamOf(chunks: (string | Uint8Array)[]) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
      controller.close();
    },
  });
}

/** A chunked POST whose body is the given stream. */
const streamed = (body: ReadableStream<Uint8Array>) =>
  new Request("https://acme.example/x", { method: "POST", headers: { ...JSON_TYPE, "transfer-encoding": "chunked" }, body, duplex: "half" } as RequestInit);

const codeOf = async (request: Request) => {
  const read = await readJsonBody(request);
  return "refused" in read ? read.refused : read.body;
};

/** A GET as the adapter hands it over: Node's Request can't carry a GET body, so the check takes the headers and the stream. */
const get = (headers: Record<string, string>, body: ReadableStream<Uint8Array> | null = null) => bodyOnGetRefusal({ headers: new Headers(headers), body });

test("a GET may carry Content-Length 0 and nothing else: a longer, empty or unreadable length, or any Transfer-Encoding, is BODY_NOT_ALLOWED", async () => {
  assert.equal(await get({}), undefined);
  assert.equal(await get({ "content-length": "0" }), undefined);
  const refused: Record<string, string>[] = [{ "content-length": "1" }, { "content-length": "" }, { "content-length": "abc" }, { "content-length": "-0" }, { "transfer-encoding": "chunked" }, { "transfer-encoding": "identity", "content-length": "0" }];
  for (const headers of refused) {
    assert.equal(await get(headers), "BODY_NOT_ALLOWED", JSON.stringify(headers));
  }
});

test("a GET whose body stream yields a byte with neither Content-Length nor Transfer-Encoding is BODY_NOT_ALLOWED; an empty stream passes", async () => {
  assert.throws(() => new Request("https://acme.example/x", { method: "GET", body: "x" }), TypeError);
  assert.equal(await bodyOnGetRefusal(new Request("https://acme.example/x")), undefined);
  assert.equal(await get({}, streamOf(["x"])), "BODY_NOT_ALLOWED");
  assert.equal(await get({}, streamOf([new Uint8Array(0), "x"])), "BODY_NOT_ALLOWED");
  assert.equal(await get({}, streamOf([])), undefined);
  assert.equal(await get({}, streamOf([new Uint8Array(0)])), undefined);
  const failing = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error("connection reset"));
    },
  });
  assert.equal(await get({}, failing), "BODY_NOT_ALLOWED");
  // It reads no further than the chunk with the first byte, then cancels the stream.
  let pulled = 0;
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(4096));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(await get({}, endless), "BODY_NOT_ALLOWED");
  assert.ok(pulled <= 2, `${pulled} chunks read`);
  assert.ok(cancelled);
  // Content-Length 0 is no body, so its stream isn't read.
  const declaredEmpty = streamOf(["x"]);
  assert.equal(await get({ "content-length": "0" }, declaredEmpty), undefined);
  assert.equal(declaredEmpty.locked, false);
});

test("a POST with neither Content-Length nor Transfer-Encoding and no body stream reads as {}, whatever its type; so does a JSON-typed Content-Length 0 with no body stream", async () => {
  assert.deepEqual(await codeOf(post(null, {})), {});
  assert.deepEqual(await codeOf(post(null, { "content-type": "text/plain" })), {});
  const declaredEmpty = new Request("https://acme.example/x", { method: "POST", headers: { ...JSON_TYPE, "content-length": "0" } });
  assert.equal(declaredEmpty.body, null);
  assert.deepEqual(await codeOf(declaredEmpty), {});
});

test("a POST whose body stream carries bytes with neither Content-Length nor Transfer-Encoding, as HTTP/2 sends it, is read, not dropped; an empty stream of any type reads as {}", async () => {
  const sent = new Request("https://acme.example/x", { method: "POST", headers: JSON_TYPE, body: '{"email":"a@b.example","password":"pw"}' });
  assert.equal(sent.headers.has("content-length"), false);
  assert.deepEqual(await codeOf(sent), { email: "a@b.example", password: "pw" });
  assert.deepEqual(await codeOf(unframed(['{"email":', '"a@b.example"}'])), { email: "a@b.example" });
  assert.equal(await codeOf(unframed(["not json"], { "content-type": "text/plain" })), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(unframed(["{}"], { ...JSON_TYPE, "content-encoding": "gzip" })), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(unframed(["{}"], {})), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(unframed([`{"a":"${"x".repeat(MAX_BODY_BYTES)}"}`])), "BODY_TOO_LARGE");
  assert.equal(await codeOf(unframed(["[]"])), "INVALID_JSON");
  assert.deepEqual(await codeOf(unframed([], {})), {});
  assert.deepEqual(await codeOf(unframed([new Uint8Array(0)], { "content-type": "text/plain" })), {});
  // Read first, so an unframed stream's type is checked before its size.
  assert.equal(await codeOf(unframed(["x".repeat(20000)], { "content-type": "text/plain" })), "UNSUPPORTED_MEDIA_TYPE");
});

test("a declared body needs application/json, at most with charset=utf-8, even when empty; an empty one reads as {}", async () => {
  assert.deepEqual(await codeOf(post("")), {});
  for (const type of ["application/json", "Application/JSON", "application/json; charset=utf-8", "application/json;charset=UTF-8", "application/json; Charset=utf-8", 'application/json; charset="utf-8"', "application/json ; charset=utf-8"]) {
    assert.deepEqual(await codeOf(post('{"a":1}', { "content-type": type })), { a: 1 }, type);
  }
  assert.equal(await codeOf(post("", {})), "UNSUPPORTED_MEDIA_TYPE");
  for (const type of ["text/plain", "application/jsonx", "application/ld+json", "application/json; charset=latin1", "application/json; charset=utf8", "application/json; boundary=x", "application/json; foo=utf-8", "application/json; charset", "application/json, text/plain"]) {
    assert.equal(await codeOf(post("", { "content-type": type })), "UNSUPPORTED_MEDIA_TYPE", type);
  }
});

test("a body encoded other than identity is UNSUPPORTED_MEDIA_TYPE", async () => {
  assert.deepEqual(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": "identity" })), {});
  assert.deepEqual(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": " Identity " })), {});
  assert.equal(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": "gzip" })), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(post("{}", { ...JSON_TYPE, "content-encoding": "identity, gzip" })), "UNSUPPORTED_MEDIA_TYPE");
});

test("more than 10240 bytes is BODY_TOO_LARGE: from Content-Length before any read, or counted as the body streams, which is then cancelled", async () => {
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
  const capThenOneMore = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(Buffer.from(fits));
      controller.enqueue(Buffer.from(" "));
      controller.close();
    },
  });
  assert.equal(await codeOf(streamed(capThenOneMore)), "BODY_TOO_LARGE");
  let pulled = 0;
  let cancelled = false;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(4096));
    },
    cancel() {
      cancelled = true;
    },
  });
  assert.equal(await codeOf(streamed(endless)), "BODY_TOO_LARGE");
  assert.ok(pulled <= 4, `${pulled} chunks read`);
  assert.ok(cancelled);
});

test("bytes that aren't strict UTF-8, a BOM, text that isn't one strict JSON object, or a stream that fails is INVALID_JSON", async () => {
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
  const failing = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.error(new Error("connection reset"));
    },
  });
  assert.equal(await codeOf(streamed(failing)), "INVALID_JSON");
});

test("the checks run in order: type and encoding, size, then JSON; a declared body's type is checked before it is read", async () => {
  const huge = "x".repeat(20000);
  const typed = post(huge, { "content-type": "text/plain" });
  assert.equal(await codeOf(typed), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(typed.bodyUsed, false);
  assert.equal(await codeOf(post(huge, { ...JSON_TYPE, "content-encoding": "gzip" })), "UNSUPPORTED_MEDIA_TYPE");
  assert.equal(await codeOf(post(huge)), "BODY_TOO_LARGE");
});

test("a body that was already read, or is locked by another reader, is a mistake in the caller, not an answer", async () => {
  const read = post("{}");
  await read.text();
  await assert.rejects(readJsonBody(read), TypeError);
  const locked = post("{}");
  locked.body?.getReader();
  assert.equal(locked.bodyUsed, false);
  await assert.rejects(readJsonBody(locked), TypeError);
  const unframedRead = unframed(["{}"]);
  await unframedRead.text();
  await assert.rejects(readJsonBody(unframedRead), TypeError);
});
