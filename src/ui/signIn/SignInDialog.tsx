// Behavior, not look: name= (FormData and refused-field focus), data-first/data-account/data-sign-out (where
// focus starts), key= per step, the hint/error ids in aria-describedby, autoComplete/inputMode. ui-tests/sign-in
// fails if they change.
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { AccountPanel } from "../landing/AccountPanel";
import { theme } from "../theme";
import { SIGN_IN_COPY } from "./copy";
import { PasswordField } from "./PasswordField";
import { createSignIn, MESSAGES, type SignInState } from "./signIn";

type Step = { step: string };

/** The longest the app host holds the form for /api/me; a later answer with an account still goes on to the landing. */
const CHECK_WAIT_MS = 5_000;
/** How long the hold runs before its status says it is checking: a live line that already has text when it appears may not be read. */
const CHECKING_NOTE_MS = 1_000;

/** One request at a time for a dialog's flow: `run` shows `label` in the status, and the step without its messages, until the next state. */
export function useStepRunner<S extends Step>(initial: () => S, withoutMessages: (state: S) => S) {
  const [state, setState] = useState(initial);
  const [progress, setProgress] = useState<string | null>(null);
  const busyRef = useRef(false);
  const activitySinceRun = useRef(false);

  const run = useCallback(
    async (action: () => Promise<S>, label: string) => {
      if (busyRef.current) {
        return;
      }
      busyRef.current = true;
      activitySinceRun.current = false;
      setProgress(label);
      setState(withoutMessages);
      const next = await action();
      busyRef.current = false;
      setProgress(null);
      setState(next);
    },
    [withoutMessages],
  );

  const noteActivity = () => {
    activitySinceRun.current = true;
  };

  return { state, setState, progress, busy: progress !== null, run, activitySinceRun, noteActivity };
}

/**
 * A dialog's focus across its steps, which the sign-in and the registration share. Returns a
 * new step that focus didn't follow, so the status names it to screen readers instead.
 */
export function useStepFocus<S extends Step>({
  rootRef,
  errorRef,
  state,
  invalid,
  error,
  shown,
  firstControl,
  activitySinceRun,
}: {
  rootRef: RefObject<HTMLElement | null>;
  errorRef: RefObject<HTMLParagraphElement | null>;
  state: S;
  invalid: string | undefined;
  error: string | undefined;
  shown: boolean;
  /** Where a step starts. */
  firstControl: (root: HTMLElement | null) => HTMLElement | null | undefined;
  activitySinceRun: RefObject<boolean>;
}) {
  // Shown before its step had a control, as while the registration's check is out.
  const awaiting = useRef(false);
  const shownStep = useRef(state.step);
  const [unfollowed, setUnfollowed] = useState<S>();

  // A new step starts on its first control; a refused field takes focus with its text selected, unless the person moved or typed while waiting.
  // Before paint: a step change removes the focused control, so focus is on the page until this runs.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const first = firstControl(root);
    const moved = shownStep.current !== state.step;
    shownStep.current = state.step;
    const active = document.activeElement;
    const ours = !active || active === document.body || Boolean(root?.contains(active));
    // The first control to appear takes the focus the dialog didn't get when shown, if nothing moved it since.
    const late = awaiting.current && Boolean(first) && ours;
    if (first) {
      awaiting.current = false;
    }
    if (!root || !ours) {
      if (moved) {
        setUnfollowed(state);
      }
      return;
    }
    if (moved || late) {
      first?.focus();
    } else if (invalid && !activitySinceRun.current) {
      const field = root.querySelector<HTMLInputElement>(`[name="${invalid}"]`);
      field?.focus();
      field?.select();
    }
  }, [state, invalid, rootRef, firstControl, activitySinceRun]);

  useEffect(() => {
    if (!shown) {
      return;
    }
    const root = rootRef.current;
    const active = document.activeElement;
    const free = !active || active === document.body || Boolean(root?.contains(active));
    if (free) {
      setUnfollowed(undefined);
      const control = firstControl(root);
      awaiting.current = !control;
      control?.focus();
    }
  }, [shown, rootRef, firstControl]);

  useEffect(() => {
    if (error) {
      errorRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [error, errorRef]);

  return unfollowed;
}

/** The dialog's panel, titled `label`: inert and unseen until `shown`. */
export function DialogFrame({
  label,
  shown,
  rootRef,
  onActivity,
  heldStatus,
  children,
}: {
  label: string;
  shown: boolean;
  rootRef: RefObject<HTMLElement | null>;
  onActivity: () => void;
  /** A status line outside the panel, so screen readers hear it while the panel is inert. */
  heldStatus?: string;
  children: ReactNode;
}) {
  const headingId = useId();
  return (
    <>
      {heldStatus !== undefined && (
        <p className={theme.srOnly} role="status" aria-live="polite">
          {heldStatus}
        </p>
      )}
      <section
        ref={rootRef}
        aria-labelledby={headingId}
        inert={!shown}
        onFocus={onActivity}
        onInput={onActivity}
        className={shown ? theme.panel : `${theme.panel} ${theme.panelHeld}`}
      >
        <h1 id={headingId} className={theme.heading}>
          {label}
        </h1>
        {children}
      </section>
    </>
  );
}

/** The status line, then the error, if any. */
export function StatusLines({
  status,
  error,
  errorId,
  errorRef,
}: {
  status: ReactNode;
  error: string | undefined;
  errorId: string;
  errorRef: RefObject<HTMLParagraphElement | null>;
}) {
  return (
    <div className={theme.messages}>
      <p className={theme.status} role="status" aria-live="polite">
        {status}
      </p>
      {error && (
        <p ref={errorRef} id={errorId} className={theme.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** A step's state without its error, invalid field, or notice. */
function withoutMessages(state: SignInState): SignInState {
  return state.step === "signedIn"
    ? { step: state.step, email: state.email, role: state.role, menu: state.menu }
    : { step: state.step };
}

export type SignedIn = Extract<SignInState, { step: "signedIn" }>;

/** The app host's landing, which takes over once signed in. */
export type LandingHooks = {
  /**
   * Whether to hold the form until the check at load signs in, or calls onSignedOut when it finds no account or
   * CHECK_WAIT_MS pass; read once as each sign-in mounts.
   */
  awaitCheck: () => boolean;
  onSignedIn: (account: SignedIn) => void;
  /** After Sign out, or a check at load that found no account in time. */
  onSignedOut: () => void;
};

/** Where a step starts: Email until it holds text, then Password; the Code field; signed in, the account on the landing, else Sign out. */
function firstControl(root: HTMLElement | null) {
  const email = root?.querySelector<HTMLInputElement>('[name="email"]');
  if (email) {
    return email.value === "" ? email : root?.querySelector<HTMLElement>('[name="password"]');
  }
  return root?.querySelector<HTMLElement>('[name="code"], [data-account], [data-sign-out]');
}

/** The sign-in, for the owner or a member. `email` is the Email field's starting text, from a registration; with `landing`, the signed-in panel is the app host's landing. */
export default function SignInDialog({ email: startEmail = "", landing }: { email?: string; landing?: LandingHooks }) {
  const errorId = useId();
  const emailId = useId();
  const hintId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const [flow] = useState(() => createSignIn());
  const checking = useRef<AbortController | null>(null);
  const { state, setState, progress, busy, run, activitySinceRun, noteActivity } = useStepRunner(
    () => flow.state,
    withoutMessages,
  );
  const [email, setEmail] = useState(startEmail);
  const [awaitCheck] = useState(() => landing?.awaitCheck() === true);
  // False while the app host's hold hides the form. From a registration there is no check to wait for.
  const [shown, setShown] = useState(!awaitCheck || startEmail !== "");
  const [noteDue, setNoteDue] = useState(false);
  const { error } = state;
  const invalid = state.step === "signedIn" ? undefined : state.invalid;
  const account = state.step === "signedIn" ? state : null;
  const wasSignedIn = useRef(false);

  useEffect(() => {
    // From a registration, the new account's form shows even over another session, which its sign-in replaces.
    if (startEmail) {
      return;
    }
    const controller = new AbortController();
    checking.current = controller;
    let holding = awaitCheck;
    // No account, or no answer in time: the sign-in's form.
    const showForm = () => {
      if (holding) {
        holding = false;
        landing?.onSignedOut();
        setShown(true);
      }
    };
    const cap = holding ? window.setTimeout(showForm, CHECK_WAIT_MS) : undefined;
    void flow.check(controller.signal).then((next) => {
      if (controller.signal.aborted) {
        return;
      }
      window.clearTimeout(cap);
      if (next) {
        setState(next);
        setShown(true);
      } else {
        showForm();
      }
    });
    return () => {
      controller.abort();
      window.clearTimeout(cap);
    };
  }, [flow, setState, startEmail, landing, awaitCheck]);

  useEffect(() => {
    if (shown) {
      return;
    }
    const timer = window.setTimeout(() => setNoteDue(true), CHECKING_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [shown]);

  // Before paint, so the landing's address and menu change with the panel.
  useLayoutEffect(() => {
    if (account) {
      wasSignedIn.current = true;
      landing?.onSignedIn(account);
    } else if (wasSignedIn.current) {
      wasSignedIn.current = false;
      landing?.onSignedOut();
    }
  }, [account, landing]);

  const unfollowed = useStepFocus({
    rootRef,
    errorRef,
    state,
    invalid,
    error,
    shown,
    firstControl,
    activitySinceRun,
  });
  const notice =
    state.step === "password" ? (
      state.notice
    ) : state === unfollowed ? (
      <span className={theme.srOnly}>{state.step === "code" ? MESSAGES.CODE_SHAPE : MESSAGES.SIGNED_IN}</span>
    ) : undefined;

  const submitCredentials = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Uncontrolled, so React never writes the password into the markup.
    const password = new FormData(event.currentTarget).get("password");
    void run(() => flow.signIn(email, typeof password === "string" ? password : ""), SIGN_IN_COPY.SIGNING_IN);
  };

  const submitCode = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const code = new FormData(event.currentTarget).get("code");
    void run(() => flow.verify(typeof code === "string" ? code : ""), SIGN_IN_COPY.SIGNING_IN);
  };

  const described = error ? errorId : undefined;
  // The Code field always reads its hint, once even when the error is the hint.
  const codeDescribed = error === MESSAGES.CODE_SHAPE ? errorId : described ? `${described} ${hintId}` : hintId;

  return (
    <DialogFrame
      label={landing && account ? "Account" : "Sign in"}
      shown={shown}
      rootRef={rootRef}
      onActivity={noteActivity}
      heldStatus={!shown && noteDue ? MESSAGES.CHECKING : ""}
    >
      {state.step === "password" ? (
        // Each step's key: unkeyed, React would reuse the password step's inputs for the next.
        <form
          key="password"
          method="post"
          className={theme.step}
          onSubmit={submitCredentials}
          // Typing drops the /api/me check, whose late answer would swap the form away; input while inert is a filler's.
          onInput={() => shown && checking.current?.abort()}
        >
          <label className={theme.label}>
            Email
            <input
              name="email"
              autoComplete="username"
              type="text"
              inputMode="email"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              maxLength={254}
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              aria-invalid={invalid === "email" || undefined}
              aria-describedby={described}
              className={theme.field}
            />
          </label>
          <PasswordField
            label="Password"
            name="password"
            autoComplete="current-password"
            invalid={invalid === "password"}
            describedBy={described}
          />
          <button type="submit" aria-disabled={busy} aria-describedby={described} className={theme.primaryButton}>
            Sign in
          </button>
        </form>
      ) : state.step === "code" ? (
        <form key="code" method="post" className={theme.step} onSubmit={submitCode}>
          <label className={theme.label}>
            Code
            {/* No inputMode or pattern: backup codes have letters, matched as typed. */}
            <input
              name="code"
              autoComplete="one-time-code"
              type="text"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              required
              aria-invalid={invalid === "code" || undefined}
              aria-describedby={codeDescribed}
              className={theme.field}
            />
          </label>
          <p id={hintId} hidden>
            {MESSAGES.CODE_SHAPE}
          </p>
          <button type="submit" aria-disabled={busy} aria-describedby={described} className={theme.primaryButton}>
            Verify
          </button>
        </form>
      ) : (
        <AccountPanel
          key="signedIn"
          email={state.email}
          role={state.role}
          landing={landing !== undefined}
          busy={busy}
          emailId={emailId}
          describedBy={described ? `${emailId} ${described}` : emailId}
          onSignOut={() => void run(() => flow.signOut(), SIGN_IN_COPY.SIGNING_OUT)}
        />
      )}
      <StatusLines status={progress ?? notice} error={error} errorId={errorId} errorRef={errorRef} />
    </DialogFrame>
  );
}
