import type { IncomingHttpHeaders } from "node:http";
import { getIP } from "@better-auth/core/utils/ip";
import { fromNodeHeaders } from "better-auth/node";
import type { Auth, AuthAdapter } from "./betterAuth.js";
import type { KnownBrowser } from "./knownBrowser.js";

type ReserveLimits = { knownBrowserPerHour: number; knownBrowserPerAccountPerHour: number; knownBrowserTotalPerHour: number };
/**
 * Requests allowed across every client in each clock minute and hour, and to one client in each clock hour.
 * With knownBrowserPerHour, each known browser of an account gets that many an hour of its own first (knownBrowser.ts),
 * all known browsers of one account together at most knownBrowserPerAccountPerHour, and all known browsers together
 * at most knownBrowserTotalPerHour. A budget sets all three or none.
 */
export type Budget = { perMinute: number; perHour: number; perClientPerHour: number } & (ReserveLimits | { [limit in keyof ReserveLimits]?: never });
/** At most perHour + knownBrowserTotalPerHour password checks an hour, 80; what one costs in CPU isn't measured. */
export const SIGN_IN_BUDGET: Budget = {
  perMinute: 20,
  perHour: 40,
  perClientPerHour: 10,
  knownBrowserPerHour: 10,
  knownBrowserPerAccountPerHour: 20,
  knownBrowserTotalPerHour: 40,
};
/** One count for the three registration steps, apart from sign-in's. */
export const REGISTER_BUDGET: Budget = { perMinute: 10, perHour: 30, perClientPerHour: 8 };

const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;

/**
 * Takes one slot from a fixed window counted in Better Auth's rateLimit table.
 * `lastRequest` holds the window's end, so Better Auth prunes the row only once it's over.
 */
export async function takeSlot(adapter: AuthAdapter, key: string, max: number, end: number, retried = false): Promise<boolean> {
  if (max < 1) {
    return false;
  }
  const where = [{ field: "key", value: key }];
  const taken = await adapter.incrementOne({
    model: "rateLimit",
    where: [...where, { field: "count", operator: "lt", value: max }],
    increment: { count: 1 },
  });
  if (taken) {
    return true;
  }
  const [row] = await adapter.findMany<{ count: number }>({ model: "rateLimit", where, limit: 1 });
  if (row) {
    // Another instance may have created the row since the update; count against it if it has room.
    return !retried && row.count < max && takeSlot(adapter, key, max, end, true);
  }
  try {
    await adapter.create({ model: "rateLimit", data: { key, count: 1, lastRequest: end } });
    return true;
  } catch (error) {
    // Another instance created the row first; count against it instead.
    if (retried) {
      throw error;
    }
    return takeSlot(adapter, key, max, end, true);
  }
}

/** The client Better Auth's per-IP limits count, read the way they read it. */
export const clientOf = (auth: Auth, headers: IncomingHttpHeaders) =>
  getIP(fromNodeHeaders(headers), auth.options) ?? "no-trusted-ip";

/**
 * Spends one request from `client`'s share of the budget `name`, then from the global budget, and
 * returns undefined, or the seconds until the refusing window ends. Each step is spent only by
 * requests the one before lets through, so one client can't drain the global budget and a burst
 * can't drain the hour's.
 */
export async function takeBudget(auth: Auth, name: string, budget: Budget, client: string, now = Date.now()) {
  const { adapter } = await auth.$context;
  const minuteEnd = (Math.floor(now / MINUTE) + 1) * MINUTE;
  const hourEnd = (Math.floor(now / HOUR) + 1) * HOUR;
  const wait = (end: number) => Math.ceil((end - now) / 1000);
  if (!(await takeSlot(adapter, `client|${name}|${client}|${hourEnd}`, budget.perClientPerHour, hourEnd))) {
    return wait(hourEnd);
  }
  if (!(await takeSlot(adapter, `global|${name}|minute|${minuteEnd}`, budget.perMinute, minuteEnd))) {
    return wait(minuteEnd);
  }
  if (!(await takeSlot(adapter, `global|${name}|hour|${hourEnd}`, budget.perHour, hourEnd))) {
    return wait(hourEnd);
  }
  return undefined;
}

/** Gives back a slot takeSlot took from the row `key`. */
async function giveSlot(adapter: AuthAdapter, key: string) {
  await adapter.incrementOne({
    model: "rateLimit",
    where: [
      { field: "key", value: key },
      { field: "count", operator: "gt", value: 0 },
    ],
    increment: { count: -1 },
  });
}

/** A known browser's account tag and device, and the hourly slots of its reserve, of its account's share and of the cap on all known browsers together. */
type Reserve = KnownBrowser & { perHour: number; perAccountPerHour: number; totalPerHour: number };

/**
 * Spends one request from the reserve that `name`'s budget keeps for one account and device, then from that account's
 * share of the cap, then from the cap on all its reserves, in place of the client's share and the global budget. False
 * when any refuses, with nothing of the reserve or the account's share spent, so the request takes the shared budget as
 * one without the cookie.
 */
export async function takeReserve(auth: Auth, name: string, reserve: Reserve, now = Date.now()) {
  const { adapter } = await auth.$context;
  const hourEnd = (Math.floor(now / HOUR) + 1) * HOUR;
  // A tag has no ':' and isn't 'all', so the account's key is never a device's or the cap's.
  const steps: [string, number][] = [
    [`${reserve.tag}:${reserve.deviceId}`, reserve.perHour],
    [reserve.tag, reserve.perAccountPerHour],
    ["all", reserve.totalPerHour],
  ];
  const taken: string[] = [];
  for (const [part, max] of steps) {
    const key = `known|${name}|${part}|${hourEnd}`;
    if (!(await takeSlot(adapter, key, max, hourEnd))) {
      for (const slot of taken.reverse()) await giveSlot(adapter, slot);
      return false;
    }
    taken.push(key);
  }
  return true;
}

/** Spends a request on its reserve when it has one and the reserve, its account's share and the cap take it, else as takeBudget does. */
export async function takeRequest(auth: Auth, name: string, budget: Budget, client: string, reserve: Reserve | undefined, now = Date.now()) {
  return reserve !== undefined && (await takeReserve(auth, name, reserve, now)) ? undefined : takeBudget(auth, name, budget, client, now);
}
