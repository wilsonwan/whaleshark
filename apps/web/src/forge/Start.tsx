import type { Verify } from "./identity";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { draftFor, isCurrentDraft, machineOf, newSessionKey } from "../composer/drafts";
import { showView } from "../history/history";
import { getMemory, memoryFor, selectTarget, remember } from "../new-session/memory";
import { useSource } from "../sessions/data";
import { Dialog } from "../ui/Dialog";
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
  checks: { summary: string };
  review: string | null;
  threads: { resolved: boolean }[];
};
function pullWorks(pull?: Pull) {
  const { checks, comments, ...rest } = pullWork;
  return {
    ...(pull?.checks.summary === "failed" && { checks }),
    ...((pull?.review === "changes-requested" || pull?.threads.some((t) => !t.resolved)) && {
      comments,
    }),
    ...rest,
  };
}
function forkLine(pull: Pull) {
  return (
    (pull.fromFork
      ? "This pull request comes from a fork"
      : "The server did not say whether this pull request comes from a fork") +
    ", so the worktree starts from " +
    pull.base +
    ". Fetch its commit " +
    pull.headCommit +
    " with `git fetch origin pull/" +
    pull.number +
    "/head` before you change anything."
  );
}
const maxPrompt = 16_384;

export function useProposal(verify?: Verify, pull?: Pull) {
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
  const works: Partial<Record<Work, { label: string; prompt: string }>> =
    view.tab === "issues" ? issueWork : pullWorks(pull);
  function start(work: Work = (Object.keys(works) as Work[])[0]!) {
    if (prepare.pending() || confirming.current || !current()) return;
    setProblem(undefined);
    const draft = draftFor(newSessionKey, machine);
    const initial = draft.read();
    const remembered = memoryFor(machine).draft;
    function blocked() {
      const state = draft.read();
      if (getMemory().starting || memoryFor(machine).starting)
        return "Wait for the outstanding session to start.";
      if (state.chips.length) return "Finish or remove attachments in New session first.";
      if (
        state.taking ||
        state.dictation?.kind === "listening" ||
        state.dictation?.kind === "transcribing"
      )
        return "Finish editing the message in New session first.";
      if (
        !isCurrentDraft(machine, newSessionKey, draft) ||
        initial !== state ||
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
          number: Number(view.item),
        }),
      ({ text: proposal }) => {
        const quote = Array.from(proposal);
        const inRepository = !pull || pull.fromFork === false;
        const intent = Array.from(
          (works[work]?.prompt ?? "") + "\n\n" + (inRepository ? "" : forkLine(pull) + "\n\n"),
        );
        const text = (quote.length + intent.length <= maxPrompt ? [...intent, ...quote] : quote)
          .slice(0, maxPrompt)
          .join("");
        function apply() {
          if (!current()) return;
          setReplace(undefined);
          const reason = blocked();
          if (reason) return setProblem(reason);
          selectTarget(machine, project);
          const target = source.forMachine?.(machine) ?? source;
          remember({
            choice: {
              source: target,
              machine: machineOf(target.getConnection()),
              project,
              checked: true,
              base: pull
                ? {
                    kind: "remote",
                    remote: "origin",
                    branch: inRepository ? pull.head : pull.base,
                  }
                : null,
            },
          });
          draft.update({
            text,
            issue: view.tab === "issues" ? { project, number: Number(view.item) } : undefined,
            from: {
              project,
              kind: view.tab === "issues" ? "issue" : "pullRequest",
              number: Number(view.item),
            },
            spans: [],
            copied: undefined,
            dictation: undefined,
            failure: null,
          });
          if (!source.forMachine) remember({ draft: text });
          showView({ kind: "new" });
        }
        const reason = blocked();
        if (reason) return setProblem(reason);
        if (draft.occupied || (!source.forMachine && remembered)) setReplace(apply);
        else apply();
      },
    );
  }
  return {
    start: prepare.busy || replace ? undefined : () => start(),
    controls: (primary = true) => (
      <>
        <Menu
          trigger={
            <Button variant={primary ? "primary" : "default"} disabled={prepare.busy || !!replace}>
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
          <Dialog
            open
            title="Replace the message you were writing in New session?"
            onOpenChange={(open) => {
              if (!open) setReplace(undefined);
            }}
            footer={
              <>
                <Button onClick={() => setReplace(undefined)}>Cancel</Button>
                <Button onClick={replace}>Replace</Button>
              </>
            }
          />
        )}
      </>
    ),
  };
}
