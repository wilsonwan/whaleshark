import { useCallback, useEffect, useState } from "react";
import { useSource } from "../sessions";
import { GitHubSignInButton, useGitHubSignIn } from "./Host";

/** Says that GitHub no longer takes the sign-in on a connected computer, and mends that. */
export function ExpiredSignIn({ machine, name }: { machine: string; name: string }) {
  const own = useSource();
  const source = own.forMachine?.(machine) ?? own;
  const signIn = useGitHubSignIn(machine);
  const [expired, setExpired] = useState(false);
  const read = useCallback(
    async (refresh: boolean) => {
      const reply = await source.forgeSignIn()?.account(refresh);
      return !!reply?.ok && reply.value.state === "signed-out" && reply.value.expired === true;
    },
    [source],
  );
  const offered = signIn !== null;
  useEffect(() => {
    if (!offered) return;
    let current = true;
    void read(false).then((next) => {
      if (current) setExpired(next);
    });
    return () => {
      current = false;
    };
  }, [offered, read]);
  if (!expired || !signIn) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-small">
      <p className="text-appr-badge-fg">GitHub needs you to sign in again on {name}.</p>
      <GitHubSignInButton signIn={signIn} onSignedIn={() => void read(true).then(setExpired)} />
    </div>
  );
}
