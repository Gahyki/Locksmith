import { readFileSync } from "node:fs";
import { parseStrictJson, STRICT_UTF8 } from "../http/json.js";
import { integerFromText, NumberText } from "./parse.js";

/** The settings file read from its text: the parsed object, or undefined when the text isn't strict JSON (V28). */
export class SettingsFile {
  constructor(readonly value: Readonly<Record<string, unknown>> | undefined) {}
}

/** Objects and arrays nest at most this deep, the top object included, so the stack size never decides the verdict. */
const MAX_DEPTH = 64;

/** A number whose text fails the integer rule becomes a NumberText, so the integer rule can refuse it. */
const settingsNumber = (text: string) => integerFromText(text) ?? new NumberText(text);

/** The settings file from its text. Text that isn't strict JSON, or nests objects and arrays more than 64 deep, is V28. */
export const parseSettingsFile = (text: string) => new SettingsFile(parseStrictJson(text, MAX_DEPTH, settingsNumber));

/** Reads locksmith.json as bytes: anything but UTF-8 without a BOM, holding strict JSON, is V28. */
export function readSettingsFile(path: string): SettingsFile {
  const bytes = readFileSync(path);
  let text: string;
  try {
    text = STRICT_UTF8.decode(bytes);
  } catch {
    return new SettingsFile(undefined);
  }
  return parseSettingsFile(text);
}
