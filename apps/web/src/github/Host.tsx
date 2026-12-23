import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from "react";
import { inSentence, useMachineName } from "../machines";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { SignInDialog, type SignInRequest } from "./SignInDialog";

const Open = createContext<((request: SignInRequest) => void) | null>(null);

/**
 * Shows the sign-in over its children, and keeps it when the button that opened it goes. A dialog
 * whose content has such a button needs one inside.
 */
export function GitHubSignInHost({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<SignInRequest | null>(null);
  return (
    <Open.Provider value={setRequest}>
      {children}
      {request && <SignInDialog {...request} close={() => setRequest(null)} />}
    </Open.Provider>
  );
}

/** Opens the sign-in to GitHub on a computer. Null where its server cannot do that. */
export function useGitHubSignIn(machine?: string): ((onSignedIn: () => void) => void) | null {
  const open = useContext(Open);
  const own = useSource();
  const source = (machine === undefined ? undefined : own.forMachine?.(machine)) ?? own;
  const offered = useSyncExternalStore(
    source.subscribeConnection,
    () => source.forgeSignIn() !== null,
  );
  const computer = inSentence(useMachineName(machine) ?? "this computer");
  if (!open || !offered) return null;
  return (onSignedIn) => open({ source, computer, onSignedIn });
}

export function GitHubSignInButton({
  signIn,
  onSignedIn,
}: {
  signIn: NonNullable<ReturnType<typeof useGitHubSignIn>>;
  onSignedIn: () => void;
}) {
  return (
    <Button variant="primary" onClick={() => signIn(onSignedIn)}>
      Sign in
    </Button>
  );
}
