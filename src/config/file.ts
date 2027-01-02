import { readFileSync } from "node:fs";
import { integerFromText, NumberText } from "./parse.js";

/** The settings file read from its text: the parsed object, or undefined when the text isn't strict JSON (V28). */
export class SettingsFile {
  constructor(readonly value: Readonly<Record<string, unknown>> | undefined) {}
}

const SPACE = /[ \t\n\r]*/y;
const NUMBER = /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y;
const LITERAL = /true|false|null/y;

class NotStrict extends Error {}

/** Objects and arrays nest at most this deep, the top object included, so the stack size never decides the verdict. */
const MAX_DEPTH = 64;

/**
 * Strict JSON (CONTRACT.md, Config): no BOM, one object, no key twice in any object, nothing after it but JSON
 * whitespace. A number whose text fails the integer rule becomes a NumberText, so the integer rule can refuse it.
 */
function parseStrict(text: string): Record<string, unknown> {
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
  // A loop, since a regex overflows on a string of millions of characters. JSON.parse refuses a control character or a bad escape.
  const string = (): string => {
    let end = at + 1;
    while (end < text.length && text[end] !== '"') end += text[end] === "\\" ? 2 : 1;
    if (end >= text.length) throw new NotStrict();
    const quoted = text.slice(at, end + 1);
    at = end + 1;
    return JSON.parse(quoted);
  };
  const nested = <T>(parse: () => T): T => {
    depth += 1;
    if (depth > MAX_DEPTH) throw new NotStrict();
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
    const number = take(NUMBER);
    return integerFromText(number) ?? new NumberText(number);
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
      take(/:/y);
      // defineProperty, so a key named __proto__ stays a key.
      Object.defineProperty(result, key, { value: value(), enumerable: true, writable: true, configurable: true });
      space();
      if (take(/[,}]/y) === "}") return result;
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
      if (take(/[,\]]/y) === "]") return result;
    }
  };
  space();
  if (text[at] !== "{") throw new NotStrict();
  const result = nested(object);
  space();
  if (at !== text.length) throw new NotStrict();
  return result;
}

/** The settings file from its text. Text that isn't strict JSON, or nests objects and arrays more than 64 deep, is V28. */
export function parseSettingsFile(text: string): SettingsFile {
  try {
    return new SettingsFile(parseStrict(text));
  } catch (error) {
    if (error instanceof NotStrict || error instanceof SyntaxError) return new SettingsFile(undefined);
    throw error;
  }
}

/** Reads locksmith.json as bytes: anything but UTF-8 without a BOM, holding strict JSON, is V28. */
export function readSettingsFile(path: string): SettingsFile {
  const bytes = readFileSync(path);
  let text: string;
  try {
    // ignoreBOM keeps a BOM in the text, so the parser refuses it.
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return new SettingsFile(undefined);
  }
  return parseSettingsFile(text);
}
