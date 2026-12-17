// The dialogs' own words, beside MESSAGES (signIn.ts) and REGISTER_MESSAGES (memberRegistration.ts): reword
// them here, and the UI specs, which import these, follow.

/** What the sign-in's status says while its request is out. */
export const SIGN_IN_COPY = {
  SIGNING_IN: "Signing in…",
  SIGNING_OUT: "Signing out…",
} as const;

/** The registration's statuses, hints and notes. */
export const REGISTER_COPY = {
  CHECKING: "Checking the invite…",
  SETTING_UP: "Setting up…",
  CREATING: "Creating your account…",
  CHOOSE_PASSWORD: "Choose a password.",
  SCAN_HINT: "Scan this with your authenticator app, or type the setup key into it.",
  ENTRY_HINT:
    "If your authenticator app has an entry for this email from a different QR code or key, such as an earlier try or invite, delete it first: only this one works.",
  QR_LABEL: "QR code for your authenticator app",
  KEY_COPIED: "Setup key copied.",
  COPY_FAILED: "Couldn't copy the key. Type it instead.",
  READY: "Your account is ready.",
  KEEP_CODES: "Each works once. Save them now; they aren't shown again.",
} as const;
