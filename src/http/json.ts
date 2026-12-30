// Strict JSON for request bodies (CONTRACT.md, Pre-filter step 4).

/** Objects and arrays nest at most this deep, the top object being the first level. */
export const MAX_JSON_DEPTH = 8;

const SPACE = /[ \t\n\r]*/y;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const LITERAL = /true|false|null/y;
const ESCAPE = /\\(?:["\\/bfnrt]|u[0-9A-Fa-f]{4})/y;

class NotStrict extends Error {}

/** Throws NotStrict unless text is one JSON object with no key twice, at most MAX_JSON_DEPTH deep, and nothing after it. */
function check(text: string) {
  let at = 0;
  const take = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const match = text.match(pattern);
    if (match === null) throw new NotStrict();
    at += match[0].length;
  };
  const string = () => {
    const start = at;
    at += 1;
    for (;;) {
      const char = text.charCodeAt(at);
      if (Number.isNaN(char) || char < 0x20) throw new NotStrict();
      if (char === 0x22) break;
      if (char === 0x5c) take(ESCAPE);
      else at += 1;
    }
    at += 1;
    return JSON.parse(text.slice(start, at)) as string;
  };
  const value = (depth: number): void => {
    take(SPACE);
    const open = text[at];
    if (open === "{" || open === "[") {
      if (depth + 1 > MAX_JSON_DEPTH) throw new NotStrict();
      if (open === "{") object(depth + 1);
      else array(depth + 1);
    } else if (open === '"') string();
    else if (open === "t" || open === "f" || open === "n") take(LITERAL);
    else take(NUMBER);
    take(SPACE);
  };
  const object = (depth: number) => {
    at += 1;
    take(SPACE);
    if (text[at] === "}") {
      at += 1;
      return;
    }
    const keys = new Set<string>();
    for (;;) {
      if (text[at] !== '"') throw new NotStrict();
      const key = string();
      if (keys.has(key)) throw new NotStrict();
      keys.add(key);
      take(SPACE);
      if (text[at] !== ":") throw new NotStrict();
      at += 1;
      value(depth);
      const next = text[at];
      at += 1;
      if (next === "}") return;
      if (next !== ",") throw new NotStrict();
      take(SPACE);
    }
  };
  const array = (depth: number) => {
    at += 1;
    take(SPACE);
    if (text[at] === "]") {
      at += 1;
      return;
    }
    for (;;) {
      value(depth);
      const next = text[at];
      at += 1;
      if (next === "]") return;
      if (next !== ",") throw new NotStrict();
    }
  };
  take(SPACE);
  if (text[at] !== "{") throw new NotStrict();
  value(0);
  if (at !== text.length) throw new NotStrict();
}

/** The object text holds under strict JSON, else undefined. text is already decoded, so a BOM shows as U+FEFF and is refused. */
export function strictJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    check(text);
  } catch (error) {
    if (error instanceof NotStrict) return undefined;
    throw error;
  }
  return JSON.parse(text) as Record<string, unknown>;
}
