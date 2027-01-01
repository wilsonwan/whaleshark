import { useState, type ReactNode } from "react";
import { GitHubSignInButton, useGitHubSignIn } from "../github";
import { useMachineName } from "../machines/name";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";

const signIn = "gh auth login";
const unnamed = "this connection";
export const outsideGitHub = new Set(["no_remote", "not_on_forge", "not_a_repository"]);

const notSignedIn = (machine: string) => `GitHub is not signed in on ${machine}.`;

export function problemText(
  code: string | undefined,
  machine: string,
  message: string,
  retryLabel = "Check again",
) {
  if (code === "forge_signed_out")
    return `${notSignedIn(machine)} Run ${signIn} there, then ${retryLabel}.`;
  if (code === "forge_unavailable")
    return `GitHub's tool is missing on ${machine}, or it is too old. Install the newest one there, run ${signIn}, then ${retryLabel}.`;
  if (code === "no_remote" || code === "not_a_repository")
    return "There is nothing on GitHub for this folder yet.";
  if (code === "not_on_forge")
    return "This folder is not on GitHub. Only GitHub is supported for now.";
  return message;
}

interface ProblemProps {
  code?: string;
  message: string;
  machine?: string;
  retry?: () => void;
  retryLabel?: string;
}

/** A failed forge read: what to do about it, and Check again or Try again to read once more. */
export function Problem(props: ProblemProps) {
  const { code, message, retry } = props;
  if (code === "forge_signed_out") return <SignedOut {...props} />;
  if (code === "forge_unavailable") return <ByCommand {...props} />;
  if (code && outsideGitHub.has(code))
    return (
      <div className="flex flex-col items-start gap-2">
        <p className="text-muted">{problemText(code, "", message)}</p>
        {retry && <Button onClick={retry}>{props.retryLabel ?? "Check again"}</Button>}
      </div>
    );
  return (
    <Frame text={<Revealed controls text={problemText(code, "", message)} />}>
      {retry && <Button onClick={retry}>{props.retryLabel ?? "Try again"}</Button>}
    </Frame>
  );
}

function SignedOut(props: ProblemProps) {
  const { machine, retry } = props;
  const inApp = useGitHubSignIn(machine);
  const name = useMachineName(machine) ?? unnamed;
  if (!inApp || !retry) return <ByCommand {...props} />;
  return (
    <Frame text={<Revealed controls text={notSignedIn(name)} />}>
      <GitHubSignInButton signIn={inApp} onSignedIn={retry} />
      <Button onClick={retry}>{props.retryLabel ?? "Check again"}</Button>
    </Frame>
  );
}

function ByCommand(props: ProblemProps) {
  const { code, message, machine, retry } = props;
  const [copied, setCopied] = useState(false);
  const name = useMachineName(machine) ?? unnamed;
  return (
    <Frame text={<Revealed controls text={problemText(code, name, message, props.retryLabel)} />}>
      <Button
        onClick={() => {
          void navigator.clipboard?.writeText(signIn).then(() => setCopied(true));
        }}
      >
        {copied ? "Copied" : "Copy command"}
      </Button>
      {retry && <Button onClick={retry}>{props.retryLabel ?? "Check again"}</Button>}
    </Frame>
  );
}

function Frame({ text, children }: { text: ReactNode; children: ReactNode }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p>{text}</p>
      <div className="flex gap-2">{children}</div>
    </div>
  );
}
