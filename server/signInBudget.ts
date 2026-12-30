import type { IncomingHttpHeaders } from "node:http";
import { getIP } from "@better-auth/core/utils/ip";
import { fromNodeHeaders } from "better-auth/node";
import type { Auth, AuthAdapter } from "./betterAuth.js";

/**
 * Requests allowed across every client in each clock minute and hour, and to one client in each clock hour.
 * With knownBrowserPerHour, an account's known browsers get that many an hour of their own instead (knownBrowser.ts).
 */
export type Budget = { perMinute: number; perHour: number; perClientPerHour: number; knownBrowserPerHour?: number };
/** So a flood can't run enough password checks to use up Hobby's CPU allowance. */
export const SIGN_IN_BUDGET: Budget = { perMinute: 20, perHour: 40, perClientPerHour: 10, knownBrowserPerHour: 10 };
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

/**
 * Spends one request from the reserve that `name`'s budget keeps for the known browsers of the account
 * `tag` names, in place of the client's share and the global budget; returns as takeBudget does.
 */
export async function takeReserve(auth: Auth, name: string, perHour: number, tag: string, now = Date.now()) {
  const { adapter } = await auth.$context;
  const hourEnd = (Math.floor(now / HOUR) + 1) * HOUR;
  return (await takeSlot(adapter, `known|${name}|${tag}|${hourEnd}`, perHour, hourEnd)) ? undefined : Math.ceil((hourEnd - now) / 1000);
}
