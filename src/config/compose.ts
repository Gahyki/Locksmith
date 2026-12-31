// Composes the settings file, the env names and the code part (CONTRACT.md, Config), then runs every rule.
import { derive, type Derived } from "./derive.js";
import { EnvPart } from "./env.js";
import { type ConfigProblem, LocksmithConfigError } from "./errors.js";
import { SettingsFile } from "./file.js";
import { fingerprintOf } from "./fingerprint.js";
import { smtpAdapterPresent } from "./mail.js";
import { isPlainObject } from "./parse.js";
import { BUDGET_NAMES, CONTAINERS, type Home, KEYS, LEAVES, SMTP_ENV_NAMES } from "./schema.js";
import type { CodeConfig, Settings } from "./types.js";
import { validate } from "./validate.js";

/** One value of a key, as one part gives it. setting names it in problems: the key, or the env name. */
export interface Given {
  readonly part: Home;
  readonly setting: string;
  readonly value: unknown;
}

export interface Collected {
  readonly given: ReadonlyMap<string, readonly Given[]>;
  /** The objects and keys the settings file holds at the top level, google and oidc included. */
  readonly fileKeys: ReadonlySet<string>;
  /** An oidc part: the file block, an oidc object in code, or a non-empty LOCKSMITH_OIDC_* env name (V24). */
  readonly oidc: boolean;
  readonly problems: readonly ConfigProblem[];
}

export interface ConfigParts {
  /** readSettingsFile's or parseSettingsFile's result, or a settings object already parsed, such as a JSON import. */
  readonly file?: SettingsFile | Readonly<Record<string, unknown>>;
  readonly env?: EnvPart;
  readonly code?: CodeConfig;
}

export interface ReadOptions {
  /** Whether the SMTP adapter resolves; asked only when the SMTP env is set. */
  readonly smtpAdapterPresent?: () => boolean;
}

export type ConfigResult =
  | {
      readonly on: true;
      readonly settings: Settings;
      readonly derived: Derived;
      readonly fingerprint: string;
      readonly warnings: readonly ConfigProblem[];
      readonly relaxations: readonly string[];
    }
  | { readonly on: false; readonly problems: readonly ConfigProblem[]; readonly warnings: readonly ConfigProblem[] };

const WHERE: Record<Home, string> = { file: "the settings file", env: "the env", code: "code" };

/** A setting as a problem shows it: `\` and every character outside printable ASCII escaped, so a problem stays one line. */
const shown = (problem: ConfigProblem): ConfigProblem => ({
  ...problem,
  setting: problem.setting.replace(/\\|[^ -~]/g, (char) => (char === "\\" ? "\\\\" : `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`)),
});

/** An unknown limits key that other budgets take, such as a reserve on register, names them. */
const unknownReason = (path: string) => {
  if (path === "mail.send") return "isn't a config key: a Mailer goes in mail.transport";
  const field = /^limits\.[^.]+\.([^.]+)$/.exec(path)?.[1];
  const budgets = field === undefined ? [] : BUDGET_NAMES.filter((budget) => LEAVES.has(`limits.${budget}.${field}`));
  return budgets.length === 0 ? "isn't a config key" : `isn't a config key: only the ${budgets.join(" and ")} budgets take it`;
};

function collect(file: Readonly<Record<string, unknown>> | undefined, env: EnvPart, code: unknown): Collected {
  const given = new Map<string, Given[]>();
  const fileKeys = new Set<string>();
  const problems: ConfigProblem[] = [];
  let oidc = env.names().some((name) => name.startsWith("LOCKSMITH_OIDC_"));
  const add = (key: string, item: Given) => given.set(key, [...(given.get(key) ?? []), item]);

  const gather = (part: "file" | "code", object: Readonly<Record<string, unknown>>, prefix: string) => {
    for (const [name, value] of Object.entries(object)) {
      // A JSON value can't be undefined; in code, null and undefined both leave a key out.
      if (value === undefined || (part === "code" && value === null)) continue;
      const path = `${prefix}${name}`;
      if (part === "file" && prefix === "") fileKeys.add(path);
      const underRelax = prefix.startsWith("relax.");
      // A dotted name is one key, so "google.clientId" at the top is unknown rather than google's clientId.
      const dotted = name.includes(".");
      const spec = dotted ? undefined : LEAVES.get(path);
      if (path === "oidc") oidc = true;
      if (spec !== undefined) {
        if (spec.homes.includes(part)) add(path, { part, setting: path, value });
        else if (underRelax) problems.push({ rule: "V18", setting: path, reason: `can't be given in ${WHERE[part]}` });
        else if (part === "file" && spec.secret === true) problems.push({ rule: "V22", setting: path, reason: "is secret-class: give it in the env or in code" });
        else problems.push({ rule: "V19", setting: path, reason: `can't be given in ${WHERE[part]}` });
      } else if (!dotted && CONTAINERS.has(path)) {
        if (isPlainObject(value)) gather(part, value, `${path}.`);
        else problems.push({ rule: path === "relax" ? "V18" : "V19", setting: path, reason: "must be an object" });
      } else {
        problems.push({ rule: underRelax ? "V18" : "V19", setting: path, reason: dotted ? "isn't a config key" : unknownReason(path) });
      }
    }
  };

  if (file !== undefined) gather("file", file, "");
  for (const spec of KEYS) {
    const value = typeof spec.env === "string" ? env.get(spec.env) : undefined;
    if (value !== undefined) add(spec.key, { part: "env", setting: String(spec.env), value });
  }
  // The SMTP env names are one key, mail.transport, read together.
  const smtp: Record<string, string> = {};
  for (const name of SMTP_ENV_NAMES) {
    const value = env.get(name);
    if (value !== undefined) smtp[name] = value;
  }
  if (Object.keys(smtp).length > 0) add("mail.transport", { part: "env", setting: "LOCKSMITH_SMTP_*", value: smtp });
  if (isPlainObject(code)) gather("code", code, "");
  else if (code !== undefined) problems.push({ rule: "V19", setting: "code", reason: "must be an object" });
  return { given, fileKeys, oidc, problems };
}

/**
 * Reads a config from its parts. Under onInvalid "off" a config with problems is off; under "throw" it throws.
 * V24, any oidc part, throws a LocksmithConfigError whatever onInvalid says, unless the file is V28: no other rule runs then.
 */
export function readConfig(parts: ConfigParts, options: ReadOptions = {}): ConfigResult {
  const fileValue = parts.file instanceof SettingsFile ? parts.file.value : (parts.file ?? {});
  const env = parts.env ?? new EnvPart(new Map());
  const code: unknown = parts.code;
  const throws = (problems: readonly ConfigProblem[], onInvalid: "off" | "throw") => {
    if (problems.some((problem) => problem.rule === "V24") || (problems.length > 0 && onInvalid === "throw")) throw new LocksmithConfigError(problems);
  };

  if (fileValue === undefined) {
    // V28 is then the only problem: no other rule runs.
    const problems: ConfigProblem[] = [{ rule: "V28", setting: "settings file", reason: "isn't strict JSON: UTF-8 without a BOM, one object, no key twice, nothing after it, at most 64 levels deep" }];
    const requested = isPlainObject(code) ? code.onInvalid : undefined;
    throws(problems, requested === undefined || requested === null || requested === "off" ? "off" : "throw");
    return { on: false, problems, warnings: [] };
  }

  const collected = collect(isPlainObject(fileValue) ? fileValue : undefined, env, code);
  const outcome = validate(collected, env, options.smtpAdapterPresent ?? smtpAdapterPresent);
  const problems = (isPlainObject(fileValue) ? outcome.problems : [{ rule: "V19" as const, setting: "settings file", reason: "must be an object" }, ...outcome.problems]).map(shown);
  throws(problems, outcome.onInvalid);
  if (problems.length > 0 || outcome.settings === undefined) return { on: false, problems, warnings: outcome.warnings };
  const { settings } = outcome;
  return {
    on: true,
    settings,
    derived: derive(settings),
    fingerprint: fingerprintOf(settings),
    warnings: outcome.warnings,
    relaxations: [...Object.keys(settings.relax), ...(settings.database.consumer === null ? [] : ["consumerDatabase"])].sort(),
  };
}
