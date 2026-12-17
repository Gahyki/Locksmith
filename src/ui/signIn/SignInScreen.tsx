import { useState, useSyncExternalStore } from "react";
import { hostRole } from "../../hosts";
import { landingState, leaveLanding, showLanding } from "../landing/landing";
import { dropRegistration, shownRegistration, subscribeRegistration } from "./inviteToken";
import RegisterDialog from "./RegisterDialog";
import SignInDialog, { type LandingHooks } from "./SignInDialog";

/** On the app host, a signed-in owner or member stays in this page, on the landing, which holds the form while it loads. */
const landingHooks = (): LandingHooks | undefined =>
  hostRole(window.location).role === "app"
    ? { awaitCheck: () => landingState() !== null, onSignedIn: showLanding, onSignedOut: leaveLanding }
    : undefined;

/** The sign-in, or the registration while an invite link's token or its codes are held. */
export function SignInScreen() {
  const held = useSyncExternalStore(subscribeRegistration, shownRegistration);
  // An ended registration drops its token, and stays until its Sign in or a newer link.
  const [registration, setRegistration] = useState(held);
  const [email, setEmail] = useState<string>();
  const [landing] = useState(landingHooks);
  if (held !== null && held !== registration) {
    setRegistration(held);
  }
  if (registration !== null) {
    return (
      <RegisterDialog
        key={registration}
        id={registration}
        onSignIn={(next) => {
          dropRegistration(registration);
          setEmail(next);
          setRegistration(null);
        }}
      />
    );
  }
  return <SignInDialog email={email} landing={landing} />;
}
