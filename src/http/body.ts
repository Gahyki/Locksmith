// The body rule (CONTRACT.md, Wire conventions: Body rule; Pre-filter steps 3 and 4).
import { STRICT_UTF8, strictJsonObject } from "./json.js";
import type { Refusal } from "./reply.js";

export const MAX_BODY_BYTES = 10240;

const NOT_JSON_TYPE: Refusal = { code: "UNSUPPORTED_MEDIA_TYPE", message: "Content-Type must be application/json." };
const UNREADABLE: Refusal = { code: "UNSUPPORTED_MEDIA_TYPE", message: "The request could not be read." };
const TOO_LARGE: Refusal = { code: "BODY_TOO_LARGE", message: "Request body is too large." };
const BAD_JSON: Refusal = { code: "INVALID_JSON", message: "Request body must be valid JSON." };

/** A request has no body when it carries neither Content-Length nor Transfer-Encoding. */
export const declaresBody = (headers: Headers) => headers.has("content-length") || headers.has("transfer-encoding");

/** Step 3, for a GET: Content-Length above 0, or one that isn't a number, or any Transfer-Encoding. */
export function bodyOnGetRefusal(headers: Headers): Refusal | undefined {
  const length = headers.get("content-length");
  if (headers.has("transfer-encoding") || (length !== null && !/^0+$/.test(length))) {
    return { code: "BODY_NOT_ALLOWED", message: "A GET request has no body." };
  }
  return undefined;
}

/** application/json, any case, with no parameter but charset=utf-8. */
function jsonTypeRefusal(header: string | null): Refusal | undefined {
  if (header === null) return NOT_JSON_TYPE;
  const [type, ...parameters] = header.split(";");
  if (type.trim().toLowerCase() !== "application/json") return NOT_JSON_TYPE;
  for (const parameter of parameters) {
    const eq = parameter.indexOf("=");
    if (eq === -1 || parameter.slice(0, eq).trim().toLowerCase() !== "charset") return NOT_JSON_TYPE;
    if (parameter.slice(eq + 1).trim().replace(/^"(.*)"$/, "$1").toLowerCase() !== "utf-8") return UNREADABLE;
  }
  return undefined;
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
 * Step 4: a POST's body as an object. No declared body, or an empty JSON-typed one, reads as {}. In order: the type,
 * the encoding, the size, then strict JSON in strict UTF-8.
 */
export async function readJsonBody(request: Request): Promise<{ body: Record<string, unknown> } | { refused: Refusal }> {
  const { headers } = request;
  if (!declaresBody(headers)) return { body: {} };
  const type = jsonTypeRefusal(headers.get("content-type"));
  if (type !== undefined) return { refused: type };
  const encoding = headers.get("content-encoding");
  if (encoding !== null && encoding.trim().toLowerCase() !== "identity") return { refused: UNREADABLE };
  const length = headers.get("content-length");
  if (length !== null && /^[0-9]+$/.test(length) && Number(length) > MAX_BODY_BYTES) return { refused: TOO_LARGE };
  if (request.bodyUsed || request.body?.locked) throw new TypeError("the request body was already read or locked");
  let bytes: Buffer;
  try {
    bytes = request.body === null ? Buffer.alloc(0) : await readCapped(request.body);
  } catch {
    return { refused: BAD_JSON };
  }
  if (bytes.byteLength > MAX_BODY_BYTES) return { refused: TOO_LARGE };
  if (bytes.byteLength === 0) return { body: {} };
  let text: string;
  try {
    text = STRICT_UTF8.decode(bytes);
  } catch {
    return { refused: BAD_JSON };
  }
  const body = strictJsonObject(text);
  return body === undefined ? { refused: BAD_JSON } : { body };
}
