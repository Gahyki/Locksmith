// Strict JSON for request bodies and the settings file (CONTRACT.md, Config; Pre-filter step 4).

/** Request bodies nest objects and arrays at most this deep, the top object being the first level. */
export const MAX_JSON_DEPTH = 8;

/** UTF-8 that refuses bad bytes and keeps a BOM in the text, so strict JSON refuses it. */
export const STRICT_UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const SPACE = /[ \t\n\r]*/y;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const LITERAL = /true|false|null/y;

class NotStrict extends Error {}

/**
 * The object text holds under strict JSON, else undefined: no BOM, one object, no key twice in any object, objects
 * and arrays at most maxDepth deep with the top object first, and nothing after it but JSON whitespace. number gives
 * each number's value from its text.
 */
export function parseStrictJson(text: string, maxDepth: number, number: (text: string) => unknown = JSON.parse): Record<string, unknown> | undefined {
  let at = 0;
  let depth = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const match = text.match(pattern);
    if (match === null) throw new NotStrict();
    at += match[0].length;
    return match[0];
  };
  const space = () => take(SPACE);
  const next = () => {
    const char = text[at];
    at += 1;
    return char;
  };
  // A loop, since a regex overflows on a string of millions of characters. JSON.parse refuses a control character or a bad escape.
  const string = (): string => {
    if (text[at] !== '"') throw new NotStrict();
    let end = at + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
    if (end >= text.length) throw new NotStrict();
    const quoted = text.slice(at, end + 1);
    at = end + 1;
    return JSON.parse(quoted);
  };
  const nested = <T>(parse: () => T): T => {
    depth += 1;
    if (depth > maxDepth) throw new NotStrict();
    const result = parse();
    depth -= 1;
    return result;
  };
  const value = (): unknown => {
    space();
    const open = text[at];
    if (open === "{") return nested(object);
    if (open === "[") return nested(array);
    if (open === '"') return string();
    if (open === "t" || open === "f" || open === "n") return JSON.parse(take(LITERAL));
    return number(take(NUMBER));
  };
  const object = () => {
    at += 1;
    const result: Record<string, unknown> = {};
    space();
    if (text[at] === "}") {
      at += 1;
      return result;
    }
    for (;;) {
      space();
      const key = string();
      if (Object.hasOwn(result, key)) throw new NotStrict();
      space();
      if (next() !== ":") throw new NotStrict();
      // defineProperty, so a key named __proto__ stays a key.
      Object.defineProperty(result, key, { value: value(), enumerable: true, writable: true, configurable: true });
      space();
      const after = next();
      if (after === "}") return result;
      if (after !== ",") throw new NotStrict();
    }
  };
  const array = () => {
    at += 1;
    const result: unknown[] = [];
    space();
    if (text[at] === "]") {
      at += 1;
      return result;
    }
    for (;;) {
      result.push(value());
      space();
      const after = next();
      if (after === "]") return result;
      if (after !== ",") throw new NotStrict();
    }
  };
  try {
    space();
    if (text[at] !== "{") throw new NotStrict();
    const result = nested(object);
    space();
    return at === text.length ? result : undefined;
  } catch (error) {
    if (error instanceof NotStrict || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** A request body's object under strict JSON, else undefined. text is already decoded, so a BOM shows as U+FEFF and is refused. */
export const strictJsonObject = (text: string) => parseStrictJson(text, MAX_JSON_DEPTH);
