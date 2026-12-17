// Behavior, not look: name= (FormData and refused-field focus), data-first (where focus starts), key= per step,
// the hint/error ids in aria-describedby, autoComplete/inputMode. ui-tests/sign-in fails if they change.
import { type FormEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { REGISTER_TITLE, ROUTE_TITLES, routeFromPath } from "../../router";
import { theme } from "../theme";
import { REGISTER_COPY } from "./copy";
import {
  dropInviteToken,
  finishedRegistrationOf,
  holdFinishedRegistration,
  registrationFlowOf,
  subscribeRegistration,
} from "./inviteToken";
import { createMemberRegistration, REGISTER_MESSAGES, type RegistrationState } from "./memberRegistration";
import { PasswordField } from "./PasswordField";
import { QrCode } from "./QrCode";
import { DialogFrame, StatusLines, useStepFocus, useStepRunner } from "./SignInDialog";

const { CHECKING, SETTING_UP, CREATING } = REGISTER_COPY;

/** What shows while the step's request is out: a start, a finish, else a check. */
const sending = (step: RegistrationState["step"]) =>
  step === "password" ? SETTING_UP : step === "code" ? CREATING : CHECKING;

/** A step's state without its error or invalid field; an ended invite keeps its message, which is all it shows. */
function withoutMessages(state: RegistrationState): RegistrationState {
  switch (state.step) {
    case "checking":
      // Try again stays drawn while it runs, so focus stays on it.
      return state.error || state.failed ? { step: "checking", failed: true } : { step: "checking" };
    case "password":
      return { step: "password", email: state.email };
    case "code":
      return { step: "code", email: state.email, totpURI: state.totpURI, setupKey: state.setupKey };
    default:
      return state;
  }
}

/** Where a step starts: Password, Code, the backup codes, or the step's button. */
function firstControl(root: HTMLElement | null) {
  return root?.querySelector<HTMLElement>("[data-first]");
}

/** "ABCDEFGH" as "ABCD EFGH", for typing into an app by hand. */
const grouped = (key: string) => key.match(/.{1,4}/g)?.join(" ") ?? key;

/**
 * Registration `id`, from an invite link: the password twice, then the authenticator app, then the
 * backup codes. `onSignIn` leaves for the sign-in, with the account's email when there may be one.
 */
export default function RegisterDialog({ id, onSignIn }: { id: number; onSignIn: (email?: string) => void }) {
  const errorId = useId();
  const hintId = useId();
  const scanId = useId();
  const entryId = useId();
  const codesId = useId();
  const keepId = useId();
  const rootRef = useRef<HTMLElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  // The codes, held when finish answers even if a newer link's registration replaced this one while it was out,
  // so this one shows them when it comes back.
  const finished = useSyncExternalStore(subscribeRegistration, () => finishedRegistrationOf(id));
  const done = useMemo<RegistrationState | null>(() => finished && { step: "done", ...finished }, [finished]);
  // The link's flow, so a registration shown again (after the codes' Sign in of the one that replaced it) goes on
  // at its step and key; a finished one shows only its codes.
  const [flow] = useState(() => registrationFlowOf(id) ?? createMemberRegistration(null));
  // A request still out when a newer link's registration replaced this one, read with the state this one starts
  // at, so this one shows its answer.
  const [left] = useState(() => {
    const answer = flow.pending;
    return answer && { answer, says: sending(flow.state.step) };
  });
  const runner = useStepRunner<RegistrationState>(() => withoutMessages(flow.state), withoutMessages);
  const { progress, busy, run, activitySinceRun, noteActivity } = runner;
  const state = done ?? runner.state;
  const [copied, setCopied] = useState<{ key: string; says: string }>();
  const error = state.step === "done" ? undefined : state.error;
  const invalid = state.step === "password" || state.step === "code" ? state.invalid : undefined;

  useEffect(() => {
    document.title = REGISTER_TITLE;
    return () => {
      document.title = ROUTE_TITLES[routeFromPath(window.location.pathname)];
    };
  }, []);

  useEffect(() => {
    if (left) {
      void run(() => left.answer, left.says);
    }
  }, [left, run]);

  // Deferred, so StrictMode's second mount sends the only check.
  useEffect(() => {
    if (finished || flow.state.step !== "checking") {
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => void run(() => flow.check(controller.signal), CHECKING));
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [finished, flow, run]);

  useEffect(() => {
    if (state.step === "ended") {
      dropInviteToken(id);
    }
  }, [state, id]);

  const unfollowed = useStepFocus({
    rootRef,
    errorRef,
    state,
    invalid,
    error,
    shown: true,
    firstControl,
    activitySinceRun,
  });
  const unfollowedSays =
    state !== unfollowed
      ? undefined
      : state.step === "password"
        ? REGISTER_COPY.CHOOSE_PASSWORD
        : state.step === "code"
          ? REGISTER_MESSAGES.CODE_SHAPE
          : state.step === "done"
            ? REGISTER_COPY.READY
            : undefined;
  const notice = unfollowedSays && <span className={theme.srOnly}>{unfollowedSays}</span>;
  const copiedSays = state.step === "code" && copied?.key === state.setupKey ? copied.says : undefined;

  const submitPassword = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    // Uncontrolled, so React never writes the password into the markup.
    const form = new FormData(event.currentTarget);
    const password = form.get("password");
    const repeat = form.get("repeat");
    void run(
      () => flow.setPassword(typeof password === "string" ? password : "", typeof repeat === "string" ? repeat : ""),
      SETTING_UP,
    );
  };

  const submitCode = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setCopied(undefined);
    const code = new FormData(event.currentTarget).get("code");
    void run(async () => {
      const next = await flow.confirm(typeof code === "string" ? code : "");
      if (next.step === "done") {
        holdFinishedRegistration(id, { email: next.email, backupCodes: next.backupCodes });
      }
      return next;
    }, CREATING);
  };

  const described = error ? errorId : undefined;
  // A field reads the error, its notes, then its hint, once even when the error is the hint.
  const describe = (hint: string, ...notes: string[]) =>
    [described, ...notes, error === hint ? undefined : hintId].filter(Boolean).join(" ");

  const copyKey = (key: string) => {
    // Without the spaces, which some apps refuse.
    navigator.clipboard.writeText(key).then(
      () => setCopied({ key, says: REGISTER_COPY.KEY_COPIED }),
      () => setCopied({ key, says: REGISTER_COPY.COPY_FAILED }),
    );
  };

  return (
    <DialogFrame label="Create account" shown rootRef={rootRef} onActivity={noteActivity}>
      {state.step === "checking" ? (
        <div key="checking" className={theme.step}>
          {(state.error || state.failed) && (
            <button
              type="button"
              data-first
              aria-disabled={busy}
              aria-describedby={described}
              className={theme.primaryButton}
              onClick={() => void run(() => flow.check(), CHECKING)}
            >
              Try again
            </button>
          )}
        </div>
      ) : state.step === "password" ? (
        <form key="password" method="post" className={theme.step} onSubmit={submitPassword}>
          <label className={theme.label}>
            Email
            {/* Read only: the invite sets it. Password managers save it with the new password. */}
            <input
              name="email"
              autoComplete="username"
              type="text"
              readOnly
              value={state.email}
              className={theme.field}
            />
          </label>
          <PasswordField
            label="Password"
            name="password"
            first
            autoComplete="new-password"
            invalid={invalid === "password"}
            describedBy={describe(REGISTER_MESSAGES.PASSWORD_LENGTH)}
          />
          <p id={hintId} className={theme.hint}>
            {REGISTER_MESSAGES.PASSWORD_LENGTH}
          </p>
          <PasswordField
            label="Repeat password"
            name="repeat"
            autoComplete="new-password"
            invalid={invalid === "repeat"}
            describedBy={described}
          />
          <button type="submit" aria-disabled={busy} aria-describedby={described} className={theme.primaryButton}>
            Continue
          </button>
        </form>
      ) : state.step === "code" ? (
        <form key="code" method="post" className={theme.step} onSubmit={submitCode}>
          <p id={scanId} className={theme.hint}>
            {REGISTER_COPY.SCAN_HINT}
          </p>
          <p id={entryId} className={theme.hint}>
            {REGISTER_COPY.ENTRY_HINT}
          </p>
          <QrCode text={state.totpURI} label={REGISTER_COPY.QR_LABEL} />
          <div className={theme.label}>
            <p>Setup key</p>
            <p className={theme.setupKey}>{grouped(state.setupKey)}</p>
          </div>
          {navigator.clipboard && (
            <button type="button" className={theme.secondaryButton} onClick={() => copyKey(state.setupKey)}>
              Copy key
            </button>
          )}
          <label className={theme.label}>
            Code
            <input
              name="code"
              data-first
              autoComplete="one-time-code"
              type="text"
              inputMode="numeric"
              autoCorrect="off"
              spellCheck={false}
              required
              aria-invalid={invalid === "code" || undefined}
              aria-describedby={describe(REGISTER_MESSAGES.CODE_SHAPE, scanId, entryId)}
              className={theme.field}
            />
          </label>
          <p id={hintId} hidden>
            {REGISTER_MESSAGES.CODE_SHAPE}
          </p>
          <button type="submit" aria-disabled={busy} aria-describedby={described} className={theme.primaryButton}>
            Create account
          </button>
        </form>
      ) : state.step === "done" ? (
        <div key="done" className={theme.step}>
          <p className={theme.value}>{REGISTER_COPY.READY}</p>
          <div className={theme.label}>
            <p id={codesId}>Backup codes</p>
            {/* Focus starts here, not on Sign in, so a second Enter can't skip past the codes. */}
            <ul
              data-first
              tabIndex={-1}
              aria-labelledby={codesId}
              aria-describedby={keepId}
              className={theme.backupCodes}
            >
              {state.backupCodes.map((backupCode) => (
                <li key={backupCode}>{backupCode}</li>
              ))}
            </ul>
          </div>
          <p id={keepId} className={theme.hint}>
            {REGISTER_COPY.KEEP_CODES}
          </p>
          <button type="button" aria-describedby={keepId} className={theme.primaryButton} onClick={() => onSignIn(state.email)}>
            Sign in
          </button>
        </div>
      ) : (
        <div key="ended" className={theme.step}>
          <button
            type="button"
            data-first
            aria-describedby={described}
            className={theme.primaryButton}
            onClick={() => onSignIn(state.email)}
          >
            Sign in
          </button>
        </div>
      )}
      <StatusLines status={progress ?? copiedSays ?? notice} error={error} errorId={errorId} errorRef={errorRef} />
    </DialogFrame>
  );
}
