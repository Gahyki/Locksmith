// The body rule (CONTRACT.md, Wire conventions: Body rule; Pre-filter steps 3 and 4).
import { STRICT_UTF8, strictJsonObject } from "./json.js";
import type { Refusal } from "./reply.js";

export const MAX_BODY_BYTES = 10240;

/** A request declares a body with Content-Length or Transfer-Encoding. With neither, as HTTP/2 allows, its stream decides. */
export const declaresBody = (headers: Headers) => headers.has("content-length") || headers.has("transfer-encoding");

/**
 * Whether a stream yields a byte, read no further than the chunk that holds it, then cancelled. A stream that fails, or
 * yields a chunk that isn't bytes, counts as one.
 */
async function yieldsByte(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return false;
      if (!(value instanceof Uint8Array) || value.byteLength > 0) return true;
    }
  } catch {
    return true;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/**
 * Step 3, for a GET: Content-Length above 0, or one that isn't a number, or any Transfer-Encoding; with neither, a body
 * stream that yields a byte or fails, as yieldsByte counts them. Content-Length 0 is taken as no body without reading.
 */
export async function bodyOnGetRefusal({ headers, body }: { readonly headers: Headers; readonly body: ReadableStream<Uint8Array> | null }): Promise<Refusal | undefined> {
  const length = headers.get("content-length");
  if (headers.has("transfer-encoding") || (length !== null && !/^0+$/.test(length))) return "BODY_NOT_ALLOWED";
  return length === null && body !== null && (await yieldsByte(body)) ? "BODY_NOT_ALLOWED" : undefined;
}

/** application/json, any case, with no parameter but charset=utf-8. */
function isJsonType(header: string | null) {
  if (header === null) return false;
  const [type, ...parameters] = header.split(";");
  return (
    type.trim().toLowerCase() === "application/json" &&
    parameters.every((parameter) => {
      const eq = parameter.indexOf("=");
      return eq !== -1 && parameter.slice(0, eq).trim().toLowerCase() === "charset" && parameter.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1").toLowerCase() === "utf-8";
    })
  );
}

/**
 * The body cut to one byte past the cap, so a longer one shows. Reading stops after the chunk that passes the cap, and
 * a chunk that isn't bytes fails the read.
 */
async function readCapped(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) throw new TypeError("a body chunk isn't bytes");
      chunks.push(value);
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) break;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, Math.min(size, MAX_BODY_BYTES + 1));
}

/** Not application/json, or encoded other than identity. */
function typeRefused(headers: Headers) {
  const encoding = headers.get("content-encoding");
  return !isJsonType(headers.get("content-type")) || (encoding !== null && encoding.trim().toLowerCase() !== "identity");
}

/**
 * Step 4: a POST's body as an object. In order: the type and encoding, the size, then strict JSON in strict UTF-8. A
 * declared body is checked for type, encoding and Content-Length before it is read; an undeclared stream is read first,
 * and checked once it has a byte. No body, an empty JSON-typed declared one and an undeclared empty stream read as {}.
 * A read that fails is INVALID_JSON, so an undeclared stream that fails is INVALID_JSON whatever its type.
 */
export async function readJsonBody(request: Request): Promise<{ body: Record<string, unknown> } | { refused: Refusal }> {
  const { headers } = request;
  const declared = declaresBody(headers);
  if (!declared && request.body === null) return { body: {} };
  if (declared) {
    if (typeRefused(headers)) return { refused: "UNSUPPORTED_MEDIA_TYPE" };
    const length = headers.get("content-length");
    if (length !== null && /^[0-9]+$/.test(length) && Number(length) > MAX_BODY_BYTES) return { refused: "BODY_TOO_LARGE" };
  }
  if (request.bodyUsed || request.body?.locked) throw new TypeError("the request body was already read or locked");
  let bytes: Buffer;
  try {
    bytes = request.body === null ? Buffer.alloc(0) : await readCapped(request.body);
  } catch {
    return { refused: "INVALID_JSON" };
  }
  if (!declared && bytes.byteLength === 0) return { body: {} };
  if (!declared && typeRefused(headers)) return { refused: "UNSUPPORTED_MEDIA_TYPE" };
  if (bytes.byteLength > MAX_BODY_BYTES) return { refused: "BODY_TOO_LARGE" };
  if (bytes.byteLength === 0) return { body: {} };
  let text: string;
  try {
    text = STRICT_UTF8.decode(bytes);
  } catch {
    return { refused: "INVALID_JSON" };
  }
  const body = strictJsonObject(text);
  return body === undefined ? { refused: "INVALID_JSON" } : { body };
}
