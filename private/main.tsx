import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { type MeResponse, ROLE_LABELS } from "../server/registrationContract.js";
import { loadAccount, signOut, toSignIn } from "./session";
import "./style.css";

type View =
  | { step: "loading" }
  | { step: "unavailable" }
  | { step: "signedIn"; me: MeResponse; busy: boolean; error?: string };

/** An example page behind the gate, for any signed-in account: who is signed in, and Sign out. */
function PrivatePage() {
  const [view, setView] = useState<View>({ step: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    void loadAccount(controller.signal).then((account) => {
      if (account) {
        setView(account.step === "signedIn" ? { ...account, busy: false } : account);
      }
    });
    return () => controller.abort();
  }, []);

  const leave = async (me: MeResponse) => {
    setView({ step: "signedIn", me, busy: true });
    if (await signOut()) {
      toSignIn();
      return;
    }
    setView({ step: "signedIn", me, busy: false, error: "Sign-out failed. Try again." });
  };

  return (
    <main>
      <a href="/">Back to your account</a>
      <h1>Private page</h1>
      {view.step === "signedIn" ? (
        <>
          <dl>
            <dt>Signed in as</dt>
            <dd>{view.me.email}</dd>
            <dt>Role</dt>
            <dd>{ROLE_LABELS[view.me.role]}</dd>
          </dl>
          <button
            type="button"
            aria-disabled={view.busy}
            onClick={() => {
              if (!view.busy) {
                void leave(view.me);
              }
            }}
          >
            Sign out
          </button>
          <p role="status">{view.busy ? "Signing out…" : ""}</p>
          {view.error && <p role="alert">{view.error}</p>}
        </>
      ) : (
        <p role="status">{view.step === "loading" ? "Loading…" : "Sign-in is unavailable."}</p>
      )}
    </main>
  );
}

const root = document.getElementById("root");
if (!root) {
  throw new Error("The React root element is missing.");
}
createRoot(root).render(
  <StrictMode>
    <PrivatePage />
  </StrictMode>,
);
