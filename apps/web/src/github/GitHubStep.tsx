import { Check } from "lucide-react";
import { useCopy } from "../help";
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
}: {
  reading: GitHubReading;
  /** Where the command has to run, as it reads inside a sentence. */
  place: string;
  check: () => void;
}) {
  const [copied, copy] = useCopy();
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
        <p role="status">Not signed in.</p>
        <div className="flex flex-wrap gap-2">
          <GitHubSignInButton signIn={signIn} onSignedIn={check} />
          <Button onClick={check}>Check again</Button>
        </div>
      </div>
    );
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="wrap-anywhere">
        {reading.state === "signed-out" ? "Not signed in." : reading.message}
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
              <div className="flex items-center gap-2 rounded-card bg-fill py-2 pr-2 pl-3.5">
                <code className="min-w-0 flex-1 text-code select-text wrap-anywhere">
                  {command}
                </code>
                <Button size="small" onClick={() => void copy(command)}>
                  {copied === "copied" ? "Copied" : "Copy"}
                </Button>
              </div>
              {copied === "failed" && (
                <p role="alert" className="text-small text-error">
                  Could not copy it. Select the text instead.
                </p>
              )}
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
