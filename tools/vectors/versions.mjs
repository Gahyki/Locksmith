// The installed versions the contract names: the generated files are made with them.
import { readFileSync } from "node:fs";

/** @param {string} name @returns {string} */
const installed = (name) => JSON.parse(readFileSync(new URL(`../../node_modules/${name}/package.json`, import.meta.url), "utf8")).version;

export const BETTER_AUTH = installed("better-auth");
export const BETTER_CALL = installed("better-call");
export const ZOD = installed("zod");
