// The private page's session: who is signed in, and Sign out. Another gated page can use it as it is.
import { isAccountRole, type MeResponse, SIGN_IN_PATH } from "../server/registrationContract.js";

/** What GET /api/me said: the account, or no answer the page can use. */
export type Account = { step: "signedIn"; me: MeResponse } | { step: "unavailable" };

const isMe = (body: unknown): body is MeResponse =>
  typeof body === "object" &&
  body !== null &&
  typeof (body as MeResponse).email === "string" &&
  isAccountRole((body as MeResponse).role);

/** Leaves for the sign-in. */
export const toSignIn = () => window.location.replace(SIGN_IN_PATH);

/** GET /api/me. On a 401 or 403 it leaves for the sign-in and resolves to null, as it does once `signal` aborts. */
export async function loadAccount(signal: AbortSignal): Promise<Account | null> {
  try {
    const response = await fetch("/api/me", { signal });
    if (response.status === 401 || response.status === 403) {
      toSignIn();
      return null;
    }
    const body: unknown = await response.json();
    return response.status === 200 && isMe(body) ? { step: "signedIn", me: body } : { step: "unavailable" };
  } catch {
    return signal.aborted ? null : { step: "unavailable" };
  }
}

/** POST /api/auth/sign-out: whether it answered 200. Better Auth checks the Origin, and the API takes only JSON bodies. */
export function signOut(): Promise<boolean> {
  return fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  }).then(
    (response) => response.status === 200,
    () => false,
  );
}
