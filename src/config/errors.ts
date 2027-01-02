/** A V-rule id of contract/config/options.json. */
export type Rule = `V${number}`;

/** One startup problem or warning. Neither field ever holds a config value. */
export interface ConfigProblem {
  readonly rule: Rule;
  readonly setting: string;
  readonly reason: string;
}

export const problemText = (problem: ConfigProblem) => `${problem.setting}: ${problem.reason} (${problem.rule})`;

/** Thrown for V24 on any config, and for every problem under onInvalid: "throw". */
export class LocksmithConfigError extends Error {
  readonly problems: readonly ConfigProblem[];

  constructor(problems: readonly ConfigProblem[]) {
    super(["Locksmith config is invalid:", ...problems.map(problemText)].join("\n"));
    this.name = "LocksmithConfigError";
    this.problems = Object.freeze([...problems]);
  }
}
