import { useEffect, useState } from "react";
import type { Account, GitSource } from "../git";

export type GitHubReading = Account | { state: "checking" } | { state: "failed"; message: string };

const checking: GitHubReading = { state: "checking" };

/** The GitHub account of the command line tool on the source's computer, read once it is wanted. */
export function useGitHubAccount(git: GitSource, wanted: boolean) {
  const [checks, setChecks] = useState(0);
  const [reading, setReading] = useState(checking);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    setReading(checking);
    void git.account(checks > 0).then((reply) => {
      if (live)
        setReading(reply.ok ? reply.value : { state: "failed", message: reply.failure.message });
    });
    return () => {
      live = false;
    };
  }, [git, wanted, checks]);
  return { reading, check: () => setChecks((count) => count + 1) };
}
