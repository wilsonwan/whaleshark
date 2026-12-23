import { Check } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useCopy } from "../help";
import type { SessionSource } from "../sessions";
import { Button, ButtonLink } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Progress as ProgressBar } from "../ui/Progress";
import { Revealed } from "../ui/Revealed";
import { Switch } from "../ui/Switch";
import { startSignIn, type Progress, type SignIn } from "./sign-in";

export interface SignInRequest {
  source: SessionSource;
  /** The source's computer, as it reads inside a sentence. */
  computer: string;
  onSignedIn: () => void;
}

const problems = {
  stopped: "The sign-in was stopped.",
  "timed-out": "The code was not used in time.",
  lost: "The connection was lost, and that stopped the sign-in.",
};

export function SignInDialog({
  source,
  computer,
  onSignedIn,
  close,
}: SignInRequest & { close: () => void }) {
  const [progress, setProgress] = useState<Progress>({ state: "choosing" });
  const [git, setGit] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const signIn = useRef<SignIn>(null);
  const gitUse = useId();
  const next = useRef<HTMLButtonElement>(null);
  const { state } = progress;
  const under = state === "starting" || state === "getting-tool" || state === "waiting";
  useEffect(() => () => signIn.current?.leave(), []);
  useLayoutEffect(() => {
    if (state !== "choosing") next.current?.focus();
    if (!under) setConfirming(false);
  }, [state, under]);

  function begin() {
    signIn.current = startSignIn(source, git, setProgress);
    if (!signIn.current) setProgress({ state: "lost" });
  }
  function leave() {
    if (state === "signed-in") onSignedIn();
    close();
  }

  return (
    <Dialog
      open
      title="Sign in to GitHub"
      onOpenChange={(open) => {
        if (open) return;
        if (state === "waiting") setConfirming(true);
        else leave();
      }}
      footer={
        state === "signed-in" ? (
          <Button ref={next} variant="primary" onClick={leave}>
            Done
          </Button>
        ) : (
          <>
            <Button ref={under ? next : undefined} onClick={leave}>
              Cancel
            </Button>
            {!under && (
              <Button ref={next} variant="primary" onClick={begin}>
                {state === "choosing" ? "Get a code" : "Try again"}
              </Button>
            )}
          </>
        )
      }
    >
      {state === "choosing" && (
        <>
          <p>
            GitHub gives you a one-time code for <Revealed controls text={computer} />, which you
            enter on its website.
          </p>
          <div className="mt-2 flex flex-col gap-1">
            <label className="flex cursor-pointer items-start gap-3">
              <Switch checked={git} onCheckedChange={setGit} aria-describedby={gitUse} />
              <span className="min-w-0 wrap-anywhere">
                This also lets Git use your GitHub account on <Revealed controls text={computer} />.
              </span>
            </label>
            <p id={gitUse} className="ml-12.5 text-small text-muted">
              Clone and push over HTTPS need it.
            </p>
          </div>
        </>
      )}
      <div role="status" className="flex flex-col gap-3 empty:hidden">
        {state === "starting" && <p>Asking GitHub for a code…</p>}
        {state === "getting-tool" && (
          <>
            <p>Getting GitHub's tool. This is needed only once.</p>
            <ProgressBar aria-label="Download of GitHub's tool" value={progress.percent} />
          </>
        )}
        {state === "waiting" && <Code code={progress.code} link={progress.link} />}
        {state === "signed-in" && (
          <>
            <p className="flex min-w-0 items-center gap-2">
              <Check aria-hidden className="size-4 shrink-0 text-done" />
              <span className="min-w-0 wrap-anywhere">
                Signed in as <strong className="font-semibold">{progress.login}</strong>
              </span>
            </p>
            {progress.git === "failed" && (
              <p className="wrap-anywhere">
                Git could not be set up. Run <code className="text-code">gh auth setup-git</code> in
                a Whaleshark terminal on <Revealed controls text={computer} />.
              </p>
            )}
          </>
        )}
      </div>
      <div role="alert" className="wrap-anywhere empty:hidden">
        {state === "failed" ? (
          <Revealed controls text={progress.message} />
        ) : state === "stopped" || state === "timed-out" || state === "lost" ? (
          problems[state]
        ) : null}
      </div>
      {confirming && (
        <Dialog
          open
          title="Stop signing in?"
          onOpenChange={setConfirming}
          footer={
            <>
              <Button onClick={() => setConfirming(false)}>Keep signing in</Button>
              <Button variant="primary" onClick={leave}>
                Stop
              </Button>
            </>
          }
        >
          <p>The code stops working.</p>
        </Dialog>
      )}
    </Dialog>
  );
}

function Code({ code, link }: { code: string; link: string }) {
  const [copied, copy] = useCopy();
  return (
    <>
      <p>Enter this code on GitHub:</p>
      <p className="rounded-card bg-fill px-3 py-5 text-center font-code text-heading tracking-widest select-text">
        {code}
      </p>
      {copied === "failed" && (
        <p className="text-small text-error">Could not copy it. Select the text instead.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button onClick={() => void copy(code)}>{copied === "copied" ? "Copied" : "Copy"}</Button>
        <ButtonLink variant="primary" href={link}>
          Open GitHub
        </ButtonLink>
        <span className="text-small text-muted">Waiting for GitHub…</span>
      </div>
    </>
  );
}
