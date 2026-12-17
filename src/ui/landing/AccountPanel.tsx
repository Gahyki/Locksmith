// This code ships in dist/, which every host serves: show only /api/me's data here, and put private UI in a gated page.
import { type AccountRole, ROLE_LABELS } from "../../../server/registrationContract.js";
import { theme } from "../theme";

/**
 * The signed-in panel: the account, its role, and Sign out. With `landing` it is the app host's landing, and
 * the account block takes focus; else the role shows for members only.
 */
export function AccountPanel({
  email,
  role,
  landing,
  busy,
  emailId,
  describedBy,
  onSignOut,
}: {
  email: string;
  role: AccountRole;
  landing: boolean;
  busy: boolean;
  emailId: string;
  describedBy: string;
  onSignOut: () => void;
}) {
  return (
    <div className={theme.step}>
      {/* Behavior, not look: data-account, data-sign-out, tabIndex and the email's id place focus and name Sign out. */}
      <div className={theme.account} tabIndex={landing ? -1 : undefined} data-account={landing ? true : undefined}>
        <p>Signed in</p>
        <p id={emailId} className={theme.accountEmail}>
          {email}
        </p>
        {(landing || role === "member") && <p>{ROLE_LABELS[role]}</p>}
      </div>
      <button
        type="button"
        data-sign-out
        aria-disabled={busy}
        aria-describedby={describedBy}
        className={theme.secondaryButton}
        onClick={onSignOut}
      >
        Sign out
      </button>
    </div>
  );
}
