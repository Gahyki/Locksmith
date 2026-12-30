// R13's query reader (CONTRACT.md, R13 step 1; vectors/callback-query.json).

export const MAX_QUERY_LENGTH = 4096;

export const CALLBACK_KEYS = ["code", "state", "error", "error_description", "scope", "authuser", "prompt", "hd", "iss"] as const;
export type CallbackKey = (typeof CALLBACK_KEYS)[number];

const LISTED: ReadonlySet<string> = new Set(CALLBACK_KEYS);
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** A form-encoded value: visible ASCII, "+" for a space, "%" and two hex digits, decoding to strict UTF-8. */
function formValue(text: string): string | undefined {
  const bytes: number[] = [];
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charCodeAt(at);
    if (char === 0x2b) bytes.push(0x20);
    else if (char === 0x25) {
      const hex = text.slice(at + 1, at + 3);
      if (!/^[0-9A-Fa-f]{2}$/.test(hex)) return undefined;
      bytes.push(Number.parseInt(hex, 16));
      at += 2;
    } else if (char >= 0x21 && char <= 0x7e) bytes.push(char);
    else return undefined;
  }
  try {
    return UTF8.decode(new Uint8Array(bytes));
  } catch {
    return undefined;
  }
}

/**
 * The listed keys of a raw query (the request-target's text after "?"), each value decoded, or undefined for
 * invalid_request: more than 4096 characters, a listed key twice, a listed value that isn't form-encoded UTF-8, or
 * neither code nor error. Keys are compared raw; unlisted ones are never decoded. With both, error wins.
 */
export function readCallbackQuery(raw: string): { params: Partial<Record<CallbackKey, string>>; use: "code" | "error" } | undefined {
  if (raw.length > MAX_QUERY_LENGTH) return undefined;
  const params: Partial<Record<CallbackKey, string>> = {};
  for (const part of raw.split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const key = eq === -1 ? part : part.slice(0, eq);
    if (!LISTED.has(key)) continue;
    const listed = key as CallbackKey;
    if (params[listed] !== undefined) return undefined;
    const value = formValue(eq === -1 ? "" : part.slice(eq + 1));
    if (value === undefined) return undefined;
    params[listed] = value;
  }
  if (params.error !== undefined) return { params, use: "error" };
  return params.code === undefined ? undefined : { params, use: "code" };
}
