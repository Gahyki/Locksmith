import { BASE_ERROR_CODES } from "@better-auth/core/error";
import type { BetterAuthOptions } from "better-auth";
import { fromNodeHeaders, toNodeHandler } from "better-auth/node";
import { TWO_FACTOR_ERROR_CODES } from "better-auth/plugins/two-factor";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { parseAuthConfig } from "./authConfig.js";
import {
  type Auth,
  type AuthCookie,
  createAuth,
  createPool,
  hasAuthCookie,
  HTTP_AUTH_ROUTES,
  SECOND_FACTOR_PATHS,
} from "./betterAuth.js";
import { createSignInLog, type SendAlert } from "./authLog.js";
import { allowGetSession, createRequireAccount } from "./accountGate.js";
import { CLIENT_IP_HEADER, clientSubnet } from "./clientIp.js";
import { KNOWN_BROWSER_COOKIE, knownBrowserFor } from "./knownBrowser.js";
import { getSmtpConfig, sendOwnerAlert } from "./mailer.js";
import { INVALID_ORIGIN_LINE, originRefusal } from "./origin.js";
import { type MeResponse, REGISTER_PATHS } from "./registrationContract.js";
import { type Budget, clientOf, REGISTER_BUDGET, SIGN_IN_BUDGET, takeRequest } from "./signInBudget.js";

// Better Auth's default basePath, which createAuthOptions keeps.
const AUTH_PATH = "/api/auth";

type AppOptions = {
  env?: NodeJS.ProcessEnv;
  /** Mails the owner about sign-ins; defaults to mailer.ts's SMTP when it is set up. */
  sendAlert?: SendAlert;
  signInBudget?: Budget;
  /** The three registration steps' shared budget. */
  registerBudget?: Budget;
  /** Replaces the Postgres pool, e.g. with an in-memory adapter in tests. */
  authDatabase?: BetterAuthOptions["database"];
};

type Issue = { readonly message: string; readonly path?: readonly (PropertyKey | { readonly key: PropertyKey })[] };
type BodySchema = { readonly "~standard": { validate: (value: unknown) => { issues?: readonly Issue[] } | Promise<{ issues?: readonly Issue[] }> } };

/** better-call 1.4.6's message for a body the route's schema refuses (dist/validator.mjs), so the early 400 reads as Better Auth's. */
const bodyMessage = (issues: readonly Issue[]) =>
  issues
    .map(({ path, message }) => `[${path?.length ? `body.${path.map((key) => (typeof key === "object" ? key.key : key)).join(".")}` : "body"}] ${message}`)
    .join("; ");

const withoutTokens = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(withoutTokens)
    : typeof value === "object" && value !== null
      ? Object.fromEntries(Object.entries(value).flatMap(([key, item]) => (key === "token" ? [] : [[key, withoutTokens(item)]])))
      : value;

/** No answer carries a token: every `token` key comes out of Better Auth's JSON, at any depth, and the rest stays. */
async function tokenFree(answer: Response) {
  if (answer.body === null) {
    return answer;
  }
  let body = await answer.text();
  try {
    body = JSON.stringify(withoutTokens(JSON.parse(body)));
  } catch {
    // Not JSON, so it holds no token key.
  }
  return new Response(body, { status: answer.status, statusText: answer.statusText, headers: answer.headers });
}

function parseInteger(
  value: string | undefined,
  name: string,
  fallback: number,
  minimum: number,
) {
  if (value === undefined || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    throw new Error(`${name} must be an integer greater than or equal to ${minimum}.`);
  }

  return parsed;
}

/**
 * The reserve a sign-in spends first, in place of the client's share and the global budget: its budget's for the account
 * and device of a valid known_browser cookie, when that account is the body email's. Any other cookie is no cookie.
 */
async function knownBrowserReserve(auth: Auth, budget: Budget, epoch: number, cookieHeader: string | undefined, email: unknown) {
  const { knownBrowserPerHour: perHour, knownBrowserTotalPerHour: totalPerHour } = budget;
  if (perHour === undefined || totalPerHour === undefined) {
    return undefined;
  }
  // The name and secret the after hook sets it with; the caller passes the epoch of the same config.
  const { createAuthCookie, secret } = await auth.$context;
  const browser = knownBrowserFor(cookieHeader, createAuthCookie(KNOWN_BROWSER_COOKIE).name, { secret, epoch }, Date.now(), email);
  return browser === undefined ? undefined : { ...browser, perHour, totalPerHour };
}

export function createApp(options: AppOptions = {}) {
  const env = options.env ?? process.env;
  const smtpConfig = getSmtpConfig(env);
  const sendAlert =
    options.sendAlert ??
    (smtpConfig ? (subject: string, text: string) => sendOwnerAlert(smtpConfig, subject, text) : undefined);
  const app = express();
  // On Vercel (which sets VERCEL=1) requests always arrive through exactly
  // one trusted proxy; without this, req.ip is a shared internal address and
  // the sign-in log would record it for every client.
  const trustedProxyHops = parseInteger(
    env.TRUST_PROXY_HOPS,
    "TRUST_PROXY_HOPS",
    env.VERCEL ? 1 : 0,
    0,
  );

  // Sign-in trusts only BETTER_AUTH_URL's origin.
  const authSettings = parseAuthConfig(env);
  if ("error" in authSettings) {
    console.error("Sign-in is not configured.", authSettings.error);
  }
  const authConfig = "config" in authSettings ? authSettings.config : undefined;
  const signInLog = createSignInLog(sendAlert, authConfig?.ownerEmail);
  // Budgets, each with the code its refusals are logged with. Sign-in's caps password checks; registration's, what reaches Better Auth.
  const budgetFor = (path: string) =>
    path === "/sign-in/email"
      ? { name: path, budget: options.signInBudget ?? SIGN_IN_BUDGET, logCode: "SIGN_IN_BUDGET" }
      : REGISTER_PATHS.has(path)
        ? { name: "/register", budget: options.registerBudget ?? REGISTER_BUDGET, logCode: "REGISTER_BUDGET" }
        : undefined;
  let auth: Auth | undefined;
  // Better Auth's own body schema for each path, for pre-filter step 6.
  let bodySchemas = new Map<string, BodySchema>();
  const getAuth = () => {
    if (authConfig && !auth) {
      const made = createAuth(authConfig, options.authDatabase ?? createPool(authConfig.databaseUrl));
      bodySchemas = new Map(Object.values(made.api).flatMap((endpoint): [string, BodySchema][] => ("body" in endpoint.options ? [[endpoint.path, endpoint.options.body]] : [])));
      auth = made;
    }
    return auth;
  };
  let originLoggedAt = Number.NEGATIVE_INFINITY;

  app.disable("x-powered-by");
  app.set("trust proxy", trustedProxyHops);
  // Better Auth's per-IP limits, its sessions and each client's share read the client from this header alone.
  app.use((request, _response, next) => {
    delete request.headers[CLIENT_IP_HEADER];
    const client = clientSubnet(trustedProxyHops, request.socket.remoteAddress, request.headersDistinct["x-forwarded-for"]);
    if (client !== null) {
      request.headers[CLIENT_IP_HEADER] = client;
    }
    next();
  });
  app.use(helmet());
  app.use("/api", (_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  // Filtered before Better Auth, whose rate limiter stores a row for every path it sees but get-session.
  app.use(AUTH_PATH, (request, response, next) => {
    if (!getAuth()) {
      response.status(503).json({ error: "Sign-in is not configured." });
      return;
    }
    if (request.baseUrl !== AUTH_PATH || HTTP_AUTH_ROUTES.get(request.path) !== request.method) {
      response.status(404).json({ error: "Not found." });
      return;
    }
    if (request.is("application/json") === false) {
      response.status(415).json({ error: "Content-Type must be application/json." });
      return;
    }
    next();
  });
  // Caps every body, auth included; Better Auth reuses the parsed body.
  app.use(express.json({ limit: "10kb", strict: true }));
  app.all(`${AUTH_PATH}/*splat`, async (request, response) => {
    const auth = getAuth();
    // getAuth makes one only from authConfig.
    if (!auth || !authConfig) {
      response.status(503).json({ error: "Sign-in is not configured." });
      return;
    }
    const path = request.path.slice(AUTH_PATH.length);
    // Pre-filter steps 5 and 6 (CONTRACT.md): what they refuse reaches no budget, no Better Auth and no sign-in log.
    if (request.method === "POST") {
      const headers = fromNodeHeaders(request.headers);
      const refusal = originRefusal(headers, { baseURL: authConfig.baseURL, extraTrustedOrigins: authConfig.trustedOrigins });
      if (refusal) {
        const origin = headers.get("origin") ?? "";
        // The line docs/sign-in.md quotes, at most once a minute as the contract logs step 1's refusals: no limit comes before it.
        if (refusal === "INVALID_ORIGIN" && !authConfig.trustedOrigins.includes(origin) && Date.now() - originLoggedAt >= 60_000) {
          originLoggedAt = Date.now();
          console.error(`${INVALID_ORIGIN_LINE} ${origin}`);
        }
        const { message, code } = BASE_ERROR_CODES[refusal];
        response.status(403).json({ message, code });
        return;
      }
      // Better Auth's own schema for the path, so a body it would refuse gets the same 400.
      const issues = (await bodySchemas.get(path)?.["~standard"].validate(request.body))?.issues;
      if (issues) {
        response.status(400).json({ message: bodyMessage(issues), code: "VALIDATION_ERROR" });
        return;
      }
    }
    if (path === "/get-session" && !(await allowGetSession(auth, authConfig.ownerEmail, request, response))) {
      return;
    }
    // Better Auth's status and body for well-formed requests without its cookies, so its rate limiter doesn't wake the database.
    const hasCookie = (cookie: AuthCookie) => hasAuthCookie(auth.options, request.headers.cookie, cookie);
    if (!hasCookie("session_token")) {
      if (path === "/sign-out") {
        response.json({ success: true });
        return;
      }
      if (SECOND_FACTOR_PATHS.has(path) && !hasCookie("two_factor")) {
        const { code, message } = TWO_FACTOR_ERROR_CODES.INVALID_TWO_FACTOR_COOKIE;
        response.status(401).json({ message, code });
        return;
      }
    }
    const loggedAuth = signInLog(auth, request, response, path);
    const shared = budgetFor(path);
    if (shared) {
      const reserve = await knownBrowserReserve(auth, shared.budget, authConfig.knownBrowserEpoch, request.headers.cookie, request.body?.email);
      const retryAfter = await takeRequest(auth, shared.name, shared.budget, clientOf(auth, request.headers), reserve);
      if (retryAfter !== undefined) {
        // Better Auth's own 429, so clients read it the same way; only the log tells them apart.
        loggedAuth.logCode = shared.logCode;
        response.setHeader("X-Retry-After", String(retryAfter));
        response.status(429).json({ message: "Too many requests. Please try again later." });
        return;
      }
    }
    // better-call builds Better Auth's URL from Host and X-Forwarded-Proto, so check it names the path filtered above.
    let built = false;
    const handler = (webRequest: Request) => {
      built = true;
      return new URL(webRequest.url).pathname === request.path
        ? loggedAuth.handler(webRequest).then(tokenFree)
        : Promise.resolve(Response.json({ error: "Not found." }, { status: 404 }));
    };
    try {
      await toNodeHandler(handler)(request, response);
    } catch (error) {
      // A URL it can't build, such as from an absolute-form target or a Host with a space.
      if (built) {
        throw error;
      }
      response.status(404).json({ error: "Not found." });
    }
  });

  app.get("/api/me", createRequireAccount(getAuth, authConfig?.ownerEmail), (_request, response) => {
    const { email, role } = response.locals.account;
    response.json({ email, role } satisfies MeResponse);
  });

  app.get("/api/health", (_request, response) => {
    response.json({ status: "ok" });
  });

  app.use((_request, response) => {
    response.status(404).json({ error: "Not found." });
  });

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (response.headersSent) {
      return;
    }

    if (error instanceof SyntaxError && "body" in error) {
      response.status(400).json({ error: "Request body must be valid JSON." });
      return;
    }

    if (typeof error === "object" && error !== null && "status" in error) {
      const status = error.status;
      if (status === 413) {
        response.status(413).json({ error: "Request body is too large." });
        return;
      }
      // Other client errors, such as a charset or Content-Encoding the body parser can't read.
      if (typeof status === "number" && status >= 400 && status < 500) {
        response.status(status).json({ error: "The request could not be read." });
        return;
      }
    }

    console.error("Unhandled API error.", error instanceof Error ? error.message : error);
    response.status(500).json({ error: "Internal server error." });
  };
  app.use(errorHandler);

  return app;
}
