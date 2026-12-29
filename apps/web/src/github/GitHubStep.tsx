import { Check } from "lucide-react";
import { CopyLine } from "../help";
import { Button } from "../ui/Button";
import type { Account } from "../git";
import { GitHubSignInButton, useGitHubSignIn } from "./Host";

export type GitHubReading = Account | { state: "checking" } | { state: "failed"; message: string };

const command = "gh auth login";
const installGuide = "https://github.com/cli/cli/blob/trunk/docs/install_linux.md";

export function GitHubStep({
  reading,
  place,
  check,
  signedOutMessage = "Not signed in.",
}: {
  reading: GitHubReading;
  /** Where the command has to run, as it reads inside a sentence. */
  place: string;
  check: () => void;
  signedOutMessage?: string;
}) {
  const signIn = useGitHubSignIn();
  if (reading.state === "checking")
    return (
      <p role="status" className="text-muted">
        Checking…
      </p>
    );
  if (reading.state === "signed-in")
    return (
      <p role="status" className="flex min-w-0 items-center gap-2">
        <Check aria-hidden className="size-4 shrink-0 text-done" />
        <span className="min-w-0 wrap-anywhere">
          Signed in as <strong className="font-semibold">{reading.login}</strong>
        </span>
      </p>
    );
  if (reading.state === "signed-out" && signIn)
    return (
      <div className="flex flex-col gap-3">
        <p role="status">{signedOutMessage}</p>
        <div className="flex flex-wrap gap-2">
          <GitHubSignInButton signIn={signIn} onSignedIn={check} />
          <Button onClick={check}>Check again</Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="wrap-anywhere">
        {reading.state === "signed-out" ? signedOutMessage : reading.message}
      </p>
      {reading.state !== "failed" && (
        <>
          {reading.state === "unavailable" && (
            <a
              href={installGuide}
              target="_blank"
              rel="noreferrer"
              className="self-start text-small text-accent underline underline-offset-2"
            >
              How to install GitHub's tool
            </a>
          )}
          {!signIn && (
            <>
              <p className="text-muted">Run this in a terminal on {place}:</p>
              <CopyLine text={command} />
            </>
          )}
        </>
      )}
      <Button className="self-start" onClick={check}>
        Check again
      </Button>
    </div>
  );
}
