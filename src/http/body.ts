// The body rule (CONTRACT.md, Wire conventions: Body rule; Pre-filter steps 3 and 4).
import { STRICT_UTF8, strictJsonObject } from "./json.js";
import type { Refusal } from "./reply.js";

export const MAX_BODY_BYTES = 10240;

/** A request has no body when it carries neither Content-Length nor Transfer-Encoding. */
export const declaresBody = (headers: Headers) => headers.has("content-length") || headers.has("transfer-encoding");

/** Step 3, for a GET: Content-Length above 0, or one that isn't a number, or any Transfer-Encoding. */
export function bodyOnGetRefusal(headers: Headers): Refusal | undefined {
  const length = headers.get("content-length");
  return headers.has("transfer-encoding") || (length !== null && !/^0+$/.test(length)) ? "BODY_NOT_ALLOWED" : undefined;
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

/** The body cut to one byte past the cap, so a longer one shows. Reading stops after the chunk that passes the cap. */
async function readCapped(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return Buffer.concat(chunks, Math.min(size, MAX_BODY_BYTES + 1));
}

/**
 * Step 4: a POST's body as an object. No declared body, or an empty JSON-typed one, reads as {}. In order: the type
 * and encoding, the size, then strict JSON in strict UTF-8.
 */
export async function readJsonBody(request: Request): Promise<{ body: Record<string, unknown> } | { refused: Refusal }> {
  const { headers } = request;
  if (!declaresBody(headers)) return { body: {} };
  const encoding = headers.get("content-encoding");
  if (!isJsonType(headers.get("content-type")) || (encoding !== null && encoding.trim().toLowerCase() !== "identity")) return { refused: "UNSUPPORTED_MEDIA_TYPE" };
  const length = headers.get("content-length");
  if (length !== null && /^[0-9]+$/.test(length) && Number(length) > MAX_BODY_BYTES) return { refused: "BODY_TOO_LARGE" };
  if (request.bodyUsed || request.body?.locked) throw new TypeError("the request body was already read or locked");
  let bytes: Buffer;
  try {
    bytes = request.body === null ? Buffer.alloc(0) : await readCapped(request.body);
  } catch {
    return { refused: "INVALID_JSON" };
  }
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
