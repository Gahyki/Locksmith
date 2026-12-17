/**
 * Every class the UI draws with: restyle the site here. Dark text on white, with a visible outline on
 * keyboard focus. Under forced colors, transparent borders turn into the system's, so buttons keep an
 * edge, and outlines (unlike Tailwind's ring shadows) stay. Each class is written out whole, so Tailwind
 * finds it. The rest of the look lives in: src/style.css (base font and color scheme), signIn/QrCode.tsx
 * (SCALE, and black on white, which must stay for scanning), signIn/PasswordField.tsx (the eye icon) and
 * private/style.css (the private page, which mirrors these colors and sizes).
 */

const focusRing = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neutral-900";

/** An aria-disabled button dims, except under forced colors, where it turns GrayText at full strength. */
const busyButton =
  "aria-disabled:cursor-not-allowed aria-disabled:not-forced-colors:opacity-60 aria-disabled:forced-colors:border-[color:GrayText] aria-disabled:forced-colors:text-[color:GrayText]";

const button = `inline-flex min-h-11 items-center justify-center rounded-md border px-4 text-sm font-medium ${focusRing} ${busyButton}`;

const link = `rounded-sm underline underline-offset-4 hover:no-underline ${focusRing}`;

export const theme = {
  /** The whole page: its colors and height. */
  page: "min-h-dvh bg-white text-neutral-900",
  /** The public home's column. */
  main: "mx-auto flex max-w-xl flex-col gap-4 px-5 py-12",
  /** The sign-in's column. */
  signInMain: "mx-auto max-w-sm px-5 py-10",
  /** The bar over the sign-in and the landing, and its row: the site's name, then the landing's menu. */
  header: "border-b border-neutral-200",
  headerRow: "mx-auto flex max-w-3xl flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4",
  siteName: `rounded-sm font-semibold ${focusRing}`,
  menu: "flex flex-wrap gap-x-5 gap-y-2 text-sm",
  /** A menu link: 44px tall, a touch target. */
  menuLink: `inline-flex min-h-11 items-center ${link}`,
  heading: "text-2xl font-semibold",
  text: "text-neutral-700",
  link,
  /** The sign-in's and the registration's panel, and its form or step. */
  panel: "flex flex-col gap-6",
  /** The panel while the app host's check holds it: drawn, so a password manager can fill it, but unseen. */
  panelHeld: "opacity-0",
  step: "flex flex-col gap-4",
  label: "flex flex-col gap-1.5 text-sm font-medium",
  /** A field: 16px text, as iOS zooms into smaller, and 46px tall, so a show button inside its border is a 44px target. */
  field:
    "w-full rounded-md border border-neutral-500 bg-white px-3 py-2.5 text-base text-neutral-900 aria-invalid:border-red-700 read-only:bg-neutral-100 read-only:text-neutral-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900",
  /** A password field, with room on its right for its show button; ::-ms-reveal is Edge's own, hidden. */
  passwordField:
    "w-full rounded-md border border-neutral-500 bg-white py-2.5 pr-11 pl-3 text-base text-neutral-900 aria-invalid:border-red-700 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-neutral-900 [&::-ms-reveal]:hidden",
  passwordBox: "relative",
  /** The show button over a password field's right end, inside its border; under forced colors it gets a backplate, as text does. */
  showButton:
    "absolute inset-y-px right-px flex w-11 items-center justify-center rounded-r-md text-neutral-600 hover:text-neutral-900 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-neutral-900 forced-colors:bg-[ButtonFace]",
  showIcon: "size-5",
  primaryButton: `${button} border-transparent bg-neutral-900 text-white hover:bg-neutral-700`,
  secondaryButton: `${button} border-neutral-500 bg-white text-neutral-900 hover:bg-neutral-100`,
  /** The signed-in account: its "Signed in" line, email and role. It takes focus as the landing shows, as a place to start, not a control. */
  account: "flex flex-col gap-1 text-sm text-neutral-700 focus:outline-hidden",
  accountEmail: "text-base font-medium text-neutral-900 wrap-anywhere",
  hint: "text-sm text-neutral-700",
  value: "text-base text-neutral-900 wrap-anywhere",
  setupKey: "font-mono text-base text-neutral-900 wrap-anywhere",
  /** Focus starts on the list, as a place to start, not a control. */
  backupCodes: "grid w-fit grid-cols-2 gap-x-8 gap-y-1 font-mono text-base text-neutral-900 focus:outline-hidden",
  /** The QR code keeps its black on white under forced colors. */
  qrCode: "h-auto max-w-full forced-color-adjust-none",
  /** The status line, then the error. */
  messages: "flex flex-col gap-1",
  status: "text-sm text-neutral-700",
  error: "text-sm text-red-700",
  srOnly: "sr-only",
} as const;
