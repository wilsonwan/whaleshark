import type { NoCommit } from "@whaleshark/protocol";
import { PathText } from "../git";
import { useMachineName } from "../machines";
import { ready, useConnection } from "../sessions";
import { Button } from "../ui/Button";
import { Command } from "../ui/Command";

const identityCommands = [
  'git config --global user.name "Your Name"',
  'git config --global user.email "you@example.com"',
];

/** Says why a new folder has no first commit, and what helps. */
export function FirstCommitStep({
  noCommit,
  disabled,
  onGoOn,
}: {
  noCommit: NoCommit;
  disabled: boolean;
  onGoOn: () => void;
}) {
  const live = ready(useConnection());
  const machine = <PathText text={useMachineName() ?? "this connection"} />;
  return (
    <div className="flex flex-col gap-3">
      {noCommit.reason === "identity" ? (
        <>
          <p>
            The folder is ready, but Git on {machine} does not know your name and email address, so
            there is no first commit. A new worktree needs one. Run these two commands in a terminal
            on {machine}, with your own name and address. Then commit README.md.
          </p>
          {identityCommands.map((command) => (
            <Command key={command} text={command} />
          ))}
        </>
      ) : noCommit.reason === "no-git" ? (
        <p>
          The folder is ready, but Git is missing or did not start on {machine}. Sessions work in
          the folder itself, without worktrees.
        </p>
      ) : (
        <>
          <p>
            The folder is ready, but Git could not make the first commit. A new worktree needs one.
          </p>
          {noCommit.message !== undefined && (
            <p className="whitespace-pre-wrap text-muted">
              <PathText text={noCommit.message} />
            </p>
          )}
        </>
      )}
      <div className="flex justify-end">
        <Button variant="primary" disabled={!live || disabled} onClick={onGoOn}>
          Go on
        </Button>
      </div>
    </div>
  );
}
