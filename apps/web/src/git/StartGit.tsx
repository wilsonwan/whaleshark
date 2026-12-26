import { type GitTarget } from "@whaleshark/protocol";
import { useState } from "react";
import { openedGit } from "./holder";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";

export const insideRepository = "This folder is inside another Git repository.";
export const firstCommit = "You can use a worktree after the first commit.";

export function StartGit({ target, reload }: { target: GitTarget; reload: () => void }) {
  const source = useSource();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  async function start() {
    setBusy(true);
    setFailure(undefined);
    const result = await source.startGit(target);
    if (result.ok) {
      if (target.project !== undefined) {
        const open = openedGit();
        if (open?.session.project === target.project) open.store.refresh();
      }
      reload();
    } else setFailure(result.failure.message);
    setBusy(false);
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button disabled={busy} onClick={() => void start()}>
        {busy ? "Starting Git…" : "Start Git here"}
      </Button>
      {failure && (
        <span role="alert" className="text-small text-error">
          {failure}
        </span>
      )}
    </div>
  );
}
