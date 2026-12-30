// What counts as mail (CONTRACT.md, Config): a Mailer in code, or the SMTP env with the SMTP adapter present.
import { integerFromText, isNewEmail, wellFormed } from "./parse.js";
import { Redacted } from "./redact.js";
import type { MailTransport } from "./types.js";

export interface SmtpRead {
  readonly transport: MailTransport | undefined;
  readonly problems: readonly { readonly rule: "V10" | "V14"; readonly setting: string; readonly reason: string }[];
}

/** The SMTP env's rules (V10, V14). values holds only the SMTP names that are set. */
export function readSmtp(values: Readonly<Record<string, string>>): SmtpRead {
  const problems: SmtpRead["problems"][number][] = [];
  for (const name of ["LOCKSMITH_SMTP_HOST", "LOCKSMITH_SMTP_PORT", "LOCKSMITH_SMTP_USER", "LOCKSMITH_SMTP_PASSWORD", "LOCKSMITH_MAIL_FROM"]) {
    if (values[name] === undefined) problems.push({ rule: "V10", setting: name, reason: "is required once any SMTP env name is set" });
  }
  for (const [name, value] of Object.entries(values)) {
    if (!wellFormed(value)) problems.push({ rule: "V10", setting: name, reason: "holds U+FFFD or an unpaired surrogate" });
  }
  const { LOCKSMITH_SMTP_HOST: host, LOCKSMITH_SMTP_USER: user, LOCKSMITH_SMTP_PASSWORD: password, LOCKSMITH_MAIL_FROM: from } = values;
  const port = values.LOCKSMITH_SMTP_PORT === undefined ? undefined : integerFromText(values.LOCKSMITH_SMTP_PORT);
  if (values.LOCKSMITH_SMTP_PORT !== undefined && (port === undefined || port < 1 || port > 65535)) {
    problems.push({ rule: "V14", setting: "LOCKSMITH_SMTP_PORT", reason: "must be a port from 1 to 65535" });
  }
  if (from !== undefined && !isNewEmail(from)) problems.push({ rule: "V10", setting: "LOCKSMITH_MAIL_FROM", reason: "must pass the new-email rule" });
  const secureText = values.LOCKSMITH_SMTP_SECURE;
  if (secureText !== undefined && secureText !== "true" && secureText !== "false") {
    problems.push({ rule: "V10", setting: "LOCKSMITH_SMTP_SECURE", reason: "must be true or false" });
  }
  if (problems.length > 0 || host === undefined || port === undefined || user === undefined || password === undefined || from === undefined) {
    return { transport: undefined, problems };
  }
  const secure = secureText === undefined ? null : secureText === "true";
  return { transport: { kind: "smtp", host, port, user, password: new Redacted(password), from, secure }, problems };
}

/** Whether the SMTP adapter's package resolves. It is only resolved here, never loaded or connected. Only a missing package counts as absent; any other failure throws. */
export function smtpAdapterPresent(resolve: (specifier: string) => string = (specifier) => import.meta.resolve(specifier)): boolean {
  try {
    resolve("emailjs");
    return true;
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === "ERR_MODULE_NOT_FOUND") return false;
    throw error;
  }
}
