// The owner's alert emails, sent through one SMTP account.
import { SMTPClient } from "emailjs";
import { SITE_NAME } from "./site.js";

type SmtpConfig = {
  host: string;
  port: number;
  user: string;
  password: string;
  from: string;
  /** Where the alerts go. */
  alertTo: string;
  secure: boolean;
};

/**
 * The mailer's settings, or null while any of SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM and
 * ALERT_TO is unset, which leaves alerts off. Throws for an SMTP_PORT that isn't a TCP port.
 */
export function getSmtpConfig(env: NodeJS.ProcessEnv): SmtpConfig | null {
  const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD, MAIL_FROM } = env;
  const alertTo = env.ALERT_TO?.trim();
  if (!SMTP_HOST || !SMTP_PORT || !SMTP_USER || !SMTP_PASSWORD || !MAIL_FROM || !alertTo) {
    return null;
  }

  const port = Number(SMTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("SMTP_PORT must be a valid TCP port.");
  }

  return {
    host: SMTP_HOST,
    port,
    user: SMTP_USER,
    password: SMTP_PASSWORD,
    from: MAIL_FROM,
    alertTo,
    secure: env.SMTP_SECURE === "true" || port === 465,
  };
}

/**
 * Prepares text for the SMTP DATA phase (RFC 5321 section 4.5.2): every line
 * ending becomes CRLF and any line starting with "." gets an extra ".", so no
 * text can form the "CRLF . CRLF" terminator. emailjs writes the body to the
 * socket as-is, so this must run before handing text to it.
 */
export function toSmtpBody(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\r\n").replace(/(^|\r\n)\./g, "$1..");
}

/** Mails `text` to ALERT_TO, the subject followed by the site's name. */
export async function sendOwnerAlert(config: SmtpConfig, subject: string, text: string): Promise<void> {
  const client = new SMTPClient({
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    ssl: config.secure,
    tls: !config.secure,
    timeout: 10_000,
  });

  try {
    await client.sendAsync({ from: config.from, to: config.alertTo, subject: `${subject} — ${SITE_NAME}`, text: toSmtpBody(text) });
  } finally {
    client.close();
  }
}
