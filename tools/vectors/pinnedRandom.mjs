// Better Auth's encryption draws its nonce from crypto.getRandomValues. While `withPinnedRandom` runs, that
// function returns SHA-256(seed ‖ counter) blocks instead, so the same seed gives the same nonce every run.
import { createHash } from "node:crypto";

/**
 * Runs `work` with crypto.getRandomValues replaced by a stream seeded with `seed`.
 * @template T
 * @param {string} seed
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
export async function withPinnedRandom(seed, work) {
  const original = globalThis.crypto.getRandomValues;
  let counter = 0;
  let pool = Buffer.alloc(0);
  /** @type {Crypto["getRandomValues"]} */
  const pinned = (array) => {
    if (!(array instanceof Uint8Array)) throw new Error("only Uint8Array draws are pinned");
    while (pool.length < array.length) {
      const block = createHash("sha256").update(`${seed}\u0000${counter}`).digest();
      counter += 1;
      pool = Buffer.concat([pool, block]);
    }
    array.set(pool.subarray(0, array.length));
    pool = pool.subarray(array.length);
    return array;
  };
  globalThis.crypto.getRandomValues = pinned;
  try {
    return await work();
  } finally {
    globalThis.crypto.getRandomValues = original;
  }
}
