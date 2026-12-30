// Conformance case ids, and kotlin's list of cases that may still fail there (conformance/pending.txt).
// A case is one file in contract/conformance/cases/, and its id is that file's path there without ".json".

const CASES = "conformance/cases/";
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/;

/**
 * Sorted ids of the cases among a contract tree's files, given as paths relative to contract/.
 * A case file whose id isn't names joined by "/", each a letter or digit and then letters, digits, ".", "_" or "-",
 * is an error, since pending.txt holds one id per line.
 * @param {Iterable<string>} paths
 */
export function caseIds(paths) {
  const ids = [];
  for (const path of paths) {
    if (!path.startsWith(CASES) || !path.endsWith(".json")) continue;
    const id = path.slice(CASES.length, -".json".length);
    if (!ID.test(id)) throw new Error(`contract/${path}: a case id is names joined by "/", each a letter or digit and then letters, digits, ".", "_" or "-"`);
    ids.push(id);
  }
  return ids.sort();
}

/**
 * The ids in `after` that `before` doesn't have: the cases a sync brings to kotlin for the first time.
 * @param {string[]} before
 * @param {string[]} after
 */
export function newCaseIds(before, after) {
  const known = new Set(before);
  return after.filter((id) => !known.has(id));
}

/**
 * pending.txt with each of `ids` it doesn't list yet appended, one per line. Its text stays as it was,
 * byte for byte, before the new lines. `undefined` is a missing file, which starts empty.
 * @param {string | undefined} text
 * @param {string[]} ids
 * @returns {{ text: string, added: string[] }}
 */
export function withPending(text, ids) {
  const have = text ?? "";
  const listed = new Set(have.split("\n").map((line) => line.trim()));
  const added = ids.filter((id) => !listed.has(id));
  const start = have === "" || have.endsWith("\n") || added.length === 0 ? have : `${have}\n`;
  return { text: start + added.map((id) => `${id}\n`).join(""), added };
}
