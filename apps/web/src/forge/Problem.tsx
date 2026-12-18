import { useState } from "react";
import { useMachineName } from "../machines/name";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";

const signIn = "gh auth login";
export const outsideGitHub = new Set(["no_remote", "not_on_forge", "not_a_repository"]);

export function problemText(code: string | undefined, machine: string, message: string) {
  if (code === "forge_signed_out")
    return `GitHub is not signed in on ${machine}. Run ${signIn} there, then Check again.`;
  if (code === "forge_unavailable")
    return `The GitHub tool (gh) is not installed on ${machine}, or the server cannot find it. Install it from cli.github.com, run ${signIn} there, then Check again.`;
  if (code === "no_remote" || code === "not_a_repository")
    return "This project has no GitHub remote.";
  if (code === "not_on_forge") return message + " Only GitHub is supported for now.";
  return message;
}

/** A failed forge read: what to do about it, and Check again or Try again to read once more. */
export function Problem({
  code,
  message,
  machine,
  retry,
}: {
  code?: string;
  message: string;
  machine?: string;
  retry?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const account = code === "forge_signed_out" || code === "forge_unavailable";
  return (
    <div role="alert" className="flex flex-col items-start gap-2">
      <p>
        {account ? (
          <AccountText code={code} machine={machine} message={message} />
        ) : (
          <Revealed controls text={problemText(code, "", message)} />
        )}
      </p>
      <div className="flex gap-2">
        {account && (
          <Button
            onClick={() => {
              void navigator.clipboard?.writeText(signIn).then(() => setCopied(true));
            }}
          >
            {copied ? "Copied" : "Copy command"}
          </Button>
        )}
        {retry && <Button onClick={retry}>{account ? "Check again" : "Try again"}</Button>}
      </div>
    </div>
  );
}

function AccountText({
  code,
  machine,
  message,
}: {
  code?: string;
  machine?: string;
  message: string;
}) {
  const name = useMachineName(machine) ?? "this connection";
  return <Revealed controls text={problemText(code, name, message)} />;
}
