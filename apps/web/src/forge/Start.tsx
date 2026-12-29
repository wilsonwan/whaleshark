import type { Reply } from "./source";
import type { Verify } from "./identity";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { draftFor, isCurrentDraft, machineOf, newSessionKey } from "../composer/drafts";
import { memoryFor } from "../new-session/memory";
import { proposalBlocked, proposeMessage, replacesMessage } from "../new-session/propose";
import { ReplaceMessageDialog } from "../new-session";
import { useFolderArchived, useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { useForge, useRead } from "./reads";

export const issueWork = {
  implement: {
    label: "Implement this issue",
    prompt: "Implement this issue, test it, and open a pull request when it is done.",
  },
  investigate: {
    label: "Investigate this issue",
    prompt:
      "Investigate this issue: find the cause and say how it could be fixed. Change nothing yet.",
  },
};
export const pullWork = {
  checks: {
    label: "Fix the failing checks",
    prompt: "Fix the failing checks on this pull request.",
  },
  comments: {
    label: "Answer the review comments",
    prompt:
      "Answer the review comments on this pull request: change the code where they are right and say why where they are not.",
  },
  review: {
    label: "Review this pull request",
    prompt:
      "Review this pull request and list what should change before it is merged. Change nothing.",
  },
  explain: {
    label: "Explain this pull request",
    prompt: "Explain this pull request: what it changes, why, and what deserves a close look.",
  },
};
export type Work = keyof typeof issueWork | keyof typeof pullWork;
type Pull = {
  number: number;
  headCommit: string;
  head: string;
  base: string;
  fromFork?: boolean;
  checks: { held?: number; counts: { failed: number } };
  review: string | null;
  threads: { resolved: boolean }[];
};
function pullWorks(pull?: Pull) {
  const { checks, comments, ...rest } = pullWork;
  return {
    ...(pull && pull.checks.counts.failed > (pull.checks.held ?? 0) && { checks }),
    ...((pull?.review === "changes-requested" || pull?.threads.some((t) => !t.resolved)) && {
      comments,
    }),
    ...rest,
  };
}
function forkLine(pull: Pull, remote: string) {
  const fetch = /^[a-zA-Z0-9._/-]+$/.test(remote)
    ? " with `git fetch " + remote + " pull/" + pull.number + "/head`"
    : " from remote " + JSON.stringify(remote) + " using ref refs/pull/" + pull.number + "/head";
  return (
    (pull.fromFork
      ? "This pull request comes from a fork"
      : "The server did not say whether this pull request comes from a fork") +
    ", so the worktree starts from " +
    pull.base +
    ". Fetch its commit " +
    pull.headCommit +
    fetch +
    " before you change anything."
  );
}
const maxPrompt = 16_384;

export function useProposal(
  verify?: Verify,
  repository?: Reply<"pullRequest">["repository"],
  pull?: Pull,
) {
  const head = pull?.headCommit;
  const { view, current } = useForge();
  const source = useSource();
  const prepare = useRead(verify);
  const [problem, setProblem] = useState<string>();
  const [replace, showReplace] = useState<() => void>();
  const confirming = useRef(false);
  function setReplace(apply?: () => void) {
    confirming.current = !!apply;
    showReplace(() => apply);
  }
  const cancelPreparation = useEffectEvent(() => {
    prepare.cancel();
  });
  useLayoutEffect(() => {
    cancelPreparation();
    setProblem(undefined);
    setReplace(undefined);
  }, [head]);
  const { machine, project } = view;
  const archived = useFolderArchived(project);
  const works: Partial<Record<Work, { label: string; prompt: string }>> =
    view.tab === "issues" ? issueWork : pullWorks(pull);
  function start(work: Work = (Object.keys(works) as Work[])[0]!) {
    if (prepare.pending() || confirming.current || !current()) return;
    setProblem(undefined);
    const draft = draftFor(newSessionKey, machine);
    const initial = draft.revision;
    const remembered = memoryFor(machine).draft;
    function blocked() {
      if (source.getState()?.projects.some((row) => row.id === project && row.archived))
        return "Bring this folder back before starting a session.";
      const reason = proposalBlocked(machine);
      if (reason) return reason;
      if (
        !isCurrentDraft(machine, newSessionKey, draft) ||
        initial !== draft.revision ||
        remembered !== memoryFor(machine).draft
      )
        return "The message in New session has changed. Try again.";
    }
    const reason = blocked();
    if (reason) return setProblem(reason);
    prepare.read(
      (forge) =>
        forge.startText({
          kind: view.tab === "issues" ? "issue" : "pullRequest",
          ...(pull && { repository }),
          number: Number(view.item),
        }),
      ({ text: proposal, remote: matched }) => {
        const remote = matched ?? "origin";
        const quote = Array.from(proposal);
        const inRepository = !pull || pull.fromFork === false;
        const intent = Array.from(
          (works[work]?.prompt ?? "") +
            "\n\n" +
            (inRepository ? "" : forkLine(pull, remote) + "\n\n"),
        );
        const text = (quote.length + intent.length <= maxPrompt ? [...intent, ...quote] : quote)
          .slice(0, maxPrompt)
          .join("");
        function apply() {
          if (!current()) return;
          setReplace(undefined);
          const reason = blocked();
          if (reason) return setProblem(reason);
          const target = source.forMachine?.(machine) ?? source;
          const base = pull && {
            kind: "remote" as const,
            remote,
            branch: inRepository ? pull.head : pull.base,
          };
          proposeMessage(
            source,
            machine,
            project,
            {
              text,
              issue: view.tab === "issues" ? { project, number: Number(view.item) } : undefined,
              from: {
                project,
                ...(matched &&
                  repository &&
                  pull &&
                  base && {
                    source: {
                      owner: repository.owner,
                      name: repository.name,
                      remote,
                      branch: base.branch,
                      base: pull.base,
                    },
                  }),
                kind: view.tab === "issues" ? "issue" : "pullRequest",
                number: Number(view.item),
              },
              base,
            },
            {
              source: target,
              machine: machineOf(target.getConnection()),
              project,
              checked: true,
              base: base ?? null,
            },
          );
        }
        const reason = blocked();
        if (reason) return setProblem(reason);
        if (replacesMessage(source, machine)) setReplace(apply);
        else apply();
      },
      ({ code, message }) => {
        if (!pull || !repository || code !== "no_remote") return false;
        const name = repository.owner + "/" + repository.name;
        setProblem(message.includes(name) ? message : name + ": " + message);
        return true;
      },
    );
  }
  return {
    start: archived || prepare.busy || replace ? undefined : () => start(),
    startWork: archived || prepare.busy || replace ? undefined : (work: Work) => start(work),
    controls: (primary = true) =>
      !archived && (
        <>
          <Menu
            trigger={
              <Button
                variant={primary ? "primary" : "default"}
                disabled={prepare.busy || !!replace}
              >
                {prepare.busy ? "Preparing…" : "Work on this"}
                <ChevronDown aria-hidden className="ml-1 inline size-4 align-[-3px]" />
              </Button>
            }
          >
            {(Object.entries(works) as [Work, { label: string }][]).map(([work, { label }]) => (
              <MenuItem key={work} onClick={() => start(work)}>
                {label}
              </MenuItem>
            ))}
          </Menu>
          {!prepare.busy && prepare.status}
          {problem && <p role="alert">{problem}</p>}
          {replace && (
            <ReplaceMessageDialog onReplace={replace} onCancel={() => setReplace(undefined)} />
          )}
        </>
      ),
  };
}
