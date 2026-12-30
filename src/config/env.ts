const OTHER_NAMES: ReadonlySet<string> = new Set(["BETTER_AUTH_SECRETS", "BETTER_AUTH_TRUSTED_ORIGINS", "VERCEL"]);

/**
 * The env names Locksmith reads: every LOCKSMITH_* name, Better Auth's two (V11) and VERCEL (trustProxyHops auto).
 * An empty value counts as unset. Printing it shows the names, never a value.
 */
export class EnvPart {
  readonly #values: ReadonlyMap<string, string>;

  constructor(values: ReadonlyMap<string, string>) {
    this.#values = values;
  }

  get(name: string): string | undefined {
    return this.#values.get(name);
  }

  names(): string[] {
    return [...this.#values.keys()].sort();
  }

  toJSON() {
    return { names: this.names() };
  }

  [Symbol.for("nodejs.util.inspect.custom")]() {
    return `EnvPart { ${this.names().join(", ")} }`;
  }
}

export function fromEnv(env: Readonly<Record<string, string | undefined>>): EnvPart {
  const values = new Map<string, string>();
  for (const [name, value] of Object.entries(env)) {
    if ((name.startsWith("LOCKSMITH_") || OTHER_NAMES.has(name)) && typeof value === "string" && value !== "") values.set(name, value);
  }
  return new EnvPart(values);
}
