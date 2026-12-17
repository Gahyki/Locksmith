import assert from "node:assert/strict";
import { test } from "node:test";
import { SMTPClient } from "emailjs";
import { getSmtpConfig, sendOwnerAlert, toSmtpBody } from "../../server/mailer.js";
import { SITE_NAME } from "../../server/site.js";

const testSmtpEnv = {
  SMTP_HOST: "smtp.example.com",
  SMTP_PORT: "587",
  SMTP_USER: "test-user",
  SMTP_PASSWORD: "test-password",
  MAIL_FROM: "website@example.com",
  ALERT_TO: " private@example.com ",
};

test("alerts are off until every mailer setting is set, ALERT_TO included", () => {
  assert.deepEqual(getSmtpConfig(testSmtpEnv), {
    host: "smtp.example.com",
    port: 587,
    user: "test-user",
    password: "test-password",
    from: "website@example.com",
    alertTo: "private@example.com",
    secure: false,
  });
  for (const name of Object.keys(testSmtpEnv)) {
    assert.equal(getSmtpConfig({ ...testSmtpEnv, [name]: undefined }), null, name);
    assert.equal(getSmtpConfig({ ...testSmtpEnv, [name]: "" }), null, name);
  }
  assert.equal(getSmtpConfig({ ...testSmtpEnv, ALERT_TO: "  " }), null);
  assert.equal(getSmtpConfig({}), null);
});

test("SMTP_SECURE=true or port 465 turns on TLS from the start, and a port that isn't one throws", () => {
  assert.equal(getSmtpConfig({ ...testSmtpEnv, SMTP_SECURE: "true" })?.secure, true);
  assert.equal(getSmtpConfig({ ...testSmtpEnv, SMTP_PORT: "465" })?.secure, true);
  assert.equal(getSmtpConfig({ ...testSmtpEnv, SMTP_SECURE: "yes" })?.secure, false);
  for (const port of ["0", "65536", "58.7", "smtp"]) {
    assert.throws(() => getSmtpConfig({ ...testSmtpEnv, SMTP_PORT: port }), /SMTP_PORT must be a valid TCP port\./, port);
  }
});

test("SMTP body helper normalizes line endings to CRLF and dot-stuffs", () => {
  assert.equal(toSmtpBody("a\nb"), "a\r\nb");
  assert.equal(toSmtpBody("a\rb"), "a\r\nb");
  assert.equal(toSmtpBody("a\r\nb\n\rc"), "a\r\nb\r\n\r\nc");
  assert.equal(toSmtpBody("a\n.\nb"), "a\r\n..\r\nb");
  assert.equal(toSmtpBody("a\r\n.\r\nMAIL FROM:<x@y>\r\n"), "a\r\n..\r\nMAIL FROM:<x@y>\r\n");
  assert.equal(toSmtpBody(".leading"), "..leading");
  assert.equal(toSmtpBody("x\n..two"), "x\r\n...two");
  assert.equal(toSmtpBody("mid.dle and end."), "mid.dle and end.");
  assert.ok(!/(^|\r\n)\.\r\n/.test(toSmtpBody("x\r.\ry")));
});

test("an alert mails from MAIL_FROM to ALERT_TO, names the site in its subject, and its body is made safe for SMTP", async (t) => {
  const sent = t.mock.method(SMTPClient.prototype, "sendAsync", async (mail: unknown) => mail);
  const config = getSmtpConfig(testSmtpEnv);
  assert.ok(config);
  await sendOwnerAlert(config, "Owner sign-in", "One\n.\nTwo");
  assert.deepEqual(
    sent.mock.calls.map((call) => call.arguments[0]),
    [{ from: "website@example.com", to: "private@example.com", subject: `Owner sign-in — ${SITE_NAME}`, text: "One\r\n..\r\nTwo" }],
  );
});
