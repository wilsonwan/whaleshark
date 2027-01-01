import {
  useEffectEvent,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Plus } from "lucide-react";
import { FormPlace, ItemEdits, Slot } from "./ItemFrame";
import { formKey } from "./keys";
import type { ForgeIssue } from "@whaleshark/protocol";
import { showView } from "../history/history";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { initial, posted, prepare, rebase, type Form } from "./draft";
import { invalidateForgeAnswers } from "./all-reads";
import { Fields } from "./Fields";
import { useFocusBack } from "./focus-back";
import { registerWrites, repositoryKey } from "./navigation";
import { useForge } from "./reads";
import { account, inspect, type Target } from "./identity";
import type { Reply, Write } from "./source";
import {
  classifyFailure,
  advice,
  createdNotices,
  remember,
  textWaits,
  type Edit,
  type Work,
} from "./work";
import { PullActions } from "./PullActions";
import { pullTerms, submission, retireSubmission } from "./pull-draft";
type Item = Reply<"issue" | "run" | "pullRequest">;

export type Action = {
  success: string;
  send: () => Promise<Outcome<Reply<Write>>>;
  edit?: Edit;
  active?: () => boolean;
  child?: number;
  question?: string;
  explanation?: string;
};
const buttons: Record<Form, [string, string, string]> = {
  createIssue: ["New issue", "Create issue", "Issue created."],
  editIssue: ["Edit", "Save", "Issue saved."],
  addComment: ["Comment", "Post comment", "Comment posted."],
  setIssueState: ["Close", "Close issue", "Issue closed."],
  setLabels: ["Labels", "Apply", "Labels updated."],
  setAssignees: ["Assignees", "Apply", "Assignees updated."],
  setMilestone: ["Milestone", "Apply", "Milestone updated."],
  addSubIssue: ["Add sub-issue", "Add", "Sub-issue added."],
};
function fieldChanged(form: Edit["form"] | undefined, before?: ForgeIssue, after?: ForgeIssue) {
  if (!before || !after) return before !== after;
  if (form === "setMilestone") return before.milestone?.number !== after.milestone?.number;
  if (form === "setLabels")
    return (
      before.labels.length !== after.labels.length ||
      before.labels.some(({ name }) => !after.labels.some((label) => label.name === name))
    );
  if (form === "setAssignees")
    return (
      before.assignees.length !== after.assignees.length ||
      before.assignees.some(
        ({ login }) => !after.assignees.some((person) => person.login === login),
      )
    );
  return false;
}

const fieldForms = new Set<Form>(["setLabels", "setAssignees", "setMilestone", "addSubIssue"]);
function editable(form: Form, issue: ForgeIssue) {
  if (form === "addComment") return issue.viewer.canComment;
  return issue.viewer.canEdit && (form !== "setIssueState" || issue.state === "open");
}

export function Writes({
  target,
  stale,
  reload,
  readVersion,
  accept,
  list,
  children,
}: {
  children?: ReactNode;
  list?: { read: () => Promise<Outcome<Reply<"issues">>>; accept: (page: Reply<"issues">) => void };
  target: Target;
  stale: boolean;
  reload: () => void;
  readVersion?: () => number;
  accept?: (item: Item) => void;
}) {
  const { forge, current, view, work, reads, scoped } = useForge();
  const [login, setLogin] = useState("");
  const [problem, setProblem] = useState("");
  const [form, setForm] = useState<Form>();
  const [question, ask] = useState<Action>();
  const [full, setFull] = useState(false);
  const [, update] = useReducer((i: number) => i + 1, 0);
  const active = useRef<Target>(undefined);
  const mounted = useRef<Work>(undefined);
  const latestList = useRef(list);
  const selected = useRef<Form>(undefined);
  const accepted = useRef<Target>(undefined);
  const editor = useRef<HTMLDivElement>(null);
  const { repository } = target;
  const repo = repositoryKey(repository);
  const pull = "pullRequest" in target ? target.pullRequest : undefined;
  const issue = "issue" in target ? target.issue : undefined;
  const run = "run" in target ? target.run : undefined;
  const keyFor = (user: string) =>
    JSON.stringify([view.machine, view.project, repo, user, view.tab, view.item]);
  const key = keyFor(login);
  const entry: Work = work!.get(key) ?? { drafts: new Map() };
  const mountEntry = useEffectEvent(() => {
    mounted.current = entry;
    if (login) work!.set(key, entry);
  });
  useLayoutEffect(() => {
    mountEntry();
    return () => {
      mounted.current = undefined;
    };
  }, [key, work]);
  useLayoutEffect(() => {
    latestList.current = list;
  });
  const saved = form && entry.drafts.get(form);
  const edit = saved && !("pull" in saved) ? saved : undefined;
  const checks = { repository, login };
  const pending = entry.pending;
  const disabled = !!pending || stale || !!problem || !!entry.stale || !login;
  const returnFocusHere = useFocusBack(form, disabled);
  useLayoutEffect(() => {
    active.current = stale ? undefined : target;
    selected.current = form;
    ask(undefined);
    return () => {
      active.current = undefined;
    };
  }, [target, stale, login, form]);
  const checkAccount = useEffectEvent(() => {
    if (accepted.current === target) {
      setProblem("");
      return;
    }
    let live = true;
    setProblem("Checking sign-in…");
    void account(forge, !!login).then((result) => {
      if (!live || !current()) return;
      if (!result.ok) return setProblem(advice(result.failure));
      if (login && result.value !== login) setForm(undefined);
      setLogin(result.value);
      setProblem("");
      const prior = work!.get(keyFor(result.value));
      if (prior && !prior.pending) prior.stale = false;
    });
    return () => {
      live = false;
    };
  });
  useLayoutEffect(() => checkAccount(), [target]);
  useLayoutEffect(() => {
    let live = true;
    if (pending)
      void pending.then(() => {
        if (live) update();
      });
    return () => {
      live = false;
    };
  }, [pending]);
  useLayoutEffect(() => {
    if (form)
      (
        editor.current?.querySelector<HTMLElement>("input,textarea") ??
        editor.current?.querySelector("button")
      )?.focus();
  }, [form]);

  function open(next: Form) {
    if (disabled || !current() || active.current !== target || entry.pending) return;
    if (
      !entry.drafts.has(next) &&
      !remember(work!, key, { form: next, draft: initial(next, issue), original: issue })
    ) {
      setFull(true);
      return;
    }
    setFull(false);
    returnFocusHere();
    setForm(next);
  }
  function dismiss(discard = false) {
    if (discard && form) entry.drafts.delete(form);
    setForm(undefined);
  }
  function send(action: Action) {
    const here = () => mounted.current === entry && current();
    const canSend = () =>
      here() && active.current === target && !entry.stale && (action.active?.() ?? true);
    if (disabled || entry.pending || !canSend()) return;
    ask(undefined);
    entry.notice = undefined;
    const unchanged = () => !action.edit || entry.drafts.get(action.edit.form) === action.edit;
    async function perform() {
      if (!canSend()) return;
      const before = await inspect(forge, target, login, canSend);
      if (!canSend() || !unchanged() || selected.current !== form) return;
      if (!before.ok) {
        entry.stale = true;
        entry.notice = "Nothing sent. " + advice(before.failure);
        return;
      }
      const snapshot = before.value;
      if (
        ("pullRequest" in snapshot &&
          pull &&
          pullTerms(snapshot.pullRequest) !== pullTerms(pull)) ||
        ("issue" in snapshot &&
          issue &&
          (snapshot.issue.updatedAt !== issue.updatedAt ||
            fieldChanged(action.edit?.form, issue, snapshot.issue) ||
            (action.edit?.form === "editIssue" && snapshot.issue.cut !== issue.cut) ||
            snapshot.issue.state !== issue.state ||
            snapshot.issue.labelsMore !== issue.labelsMore ||
            snapshot.issue.assigneesMore !== issue.assigneesMore ||
            (action.child !== undefined &&
              !snapshot.issue.subIssueItems.some((child) => child.number === action.child)) ||
            snapshot.issue.viewer.canEdit !== issue.viewer.canEdit ||
            snapshot.issue.viewer.canComment !== issue.viewer.canComment)) ||
        ("run" in snapshot &&
          run &&
          (snapshot.run.number !== run.number ||
            snapshot.run.workflow !== run.workflow ||
            snapshot.run.attempt !== run.attempt ||
            snapshot.run.headCommit !== run.headCommit ||
            snapshot.run.canCancel !== run.canCancel ||
            snapshot.run.canRerun !== run.canRerun ||
            JSON.stringify(snapshot.run.approval) !== JSON.stringify(run.approval) ||
            snapshot.run.result !== run.result))
      ) {
        entry.notice = "Nothing sent. The item changed. Check the latest version.";
        if ("pullRequest" in snapshot || "issue" in snapshot || "run" in snapshot) {
          for (const cancel of reads ?? []) cancel();
          accepted.current = snapshot;
          accept?.(snapshot);
        }
        return;
      }
      const result = await action.send();
      const submitted = action.edit;
      const failure = result.ok ? undefined : classifyFailure(result.failure);
      const partial = failure?.commented && submitted?.form === "setIssueState";
      const confirmed = result.ok || failure?.confirmed;
      const conflict = failure?.conflict;
      const blocked = failure?.blocked;
      if (here() && (confirmed || failure?.uncertain || conflict || partial)) {
        for (const cancel of reads ?? []) cancel();
      }
      if (confirmed || partial)
        invalidateForgeAnswers([{ project: view.project, repository: repo }], view);
      if (submitted?.form === "revertPullRequest" && result.ok && "number" in result.value) {
        const sameDraft = unchanged();
        if (sameDraft) entry.drafts.delete(submitted.form);
        if (canSend() && sameDraft)
          showView({
            ...view,
            origin: undefined,
            answerUrl: undefined,
            item: String(result.value.number),
            repository: repo,
          });
        return;
      }
      const refreshList = conflict && !issue && !run && !pull;
      const version = readVersion?.();
      const fresh = () => here() && readVersion?.() === version;
      const followUp =
        here() && !refreshList && (result.ok || conflict || (partial && !blocked))
          ? await inspect(forge, target, login, fresh, latestList.current?.read, conflict)
          : undefined;
      const after = fresh() ? followUp : undefined;
      const latest = submitted && entry.drafts.get(submitted.form);
      const same =
        unchanged() ||
        !!(
          latest &&
          "pull" in latest &&
          submitted &&
          "pull" in submitted &&
          submission(latest) === submission(submitted)
        );
      if (confirmed && submitted && same) {
        entry.drafts.delete(submitted.form);
        if (here() && selected.current === submitted.form) setForm(undefined);
      } else if (submitted && latest && (confirmed || failure?.uncertain)) {
        if ("pull" in latest && "pull" in submitted)
          retireSubmission(latest, submitted, !!failure?.uncertain);
        else if (same) latest.retired = true;
      }
      if (partial && submitted && !failure?.confirmed) {
        const latest = entry.drafts.get(submitted.form);
        if (latest && !("pull" in latest) && latest.draft.body === submitted.draft.body)
          entry.drafts.set(submitted.form, { ...latest, draft: posted(latest.draft) });
      }
      const created =
        result.ok && submitted?.form === "createIssue"
          ? (result.value as Reply<"createIssue">)
          : undefined;
      const report = here() && (!pull || same);
      if (report)
        entry.notice = created
          ? [
              `Created issue #${created.issue.number}.`,
              created.metadataFailed,
              created.parentFailed,
            ]
              .filter(Boolean)
              .join(" ")
          : result.ok
            ? "merged" in result.value && result.value.commit
              ? action.success + " " + result.value.commit
              : "autoMerge" in result.value
                ? result.value.autoMerge.enabled
                  ? "Automatic merging enabled by " + result.value.autoMerge.method + "."
                  : "Automatic merging disabled."
                : action.success
            : [pull && result.failure.code, advice(result.failure)].filter(Boolean).join(" ");
      entry.stale ||=
        (!here() && (!pull || confirmed)) ||
        blocked ||
        refreshList ||
        (after !== undefined && !after.ok);
      if (report && submitted?.form === "revertPullRequest" && !result.ok && conflict)
        entry.notice = result.failure.message;
      else if (report && conflict && latest) latest.conflict = true;
      if (!here()) return;
      if (refreshList) return reload();
      if (!after) return;
      if (!after.ok) {
        if (report) entry.notice += " " + advice(after.failure);
        return;
      }
      if ("pullRequest" in after.value || "issue" in after.value || "run" in after.value) {
        for (const cancel of reads ?? []) cancel();
        accepted.current = after.value;
        accept?.(after.value);
      } else if (
        created &&
        selected.current === "createIssue" &&
        !entry.drafts.has("createIssue") &&
        (document.activeElement === document.body ||
          editor.current?.contains(document.activeElement))
      ) {
        const next = { ...view, item: String(created.issue.number), repository: repo };
        createdNotices.set(next, entry.notice!);
        entry.notice = undefined;
        latestList.current?.accept(after.value);
        showView(next);
      } else latestList.current?.accept(after.value);
    }
    entry.pending = Promise.resolve()
      .then(perform)
      .finally(() => {
        entry.pending = undefined;
      });
    update();
  }
  const rerun = (failedOnly: boolean) =>
    send({
      success: "Rerun request accepted.",
      send: () => forge.rerunRun({ ...checks, run: run!.id, failedOnly }),
    });
  const failedJobs = run?.canRerun && run.result === "failed";
  useLayoutEffect(() =>
    pull || scoped
      ? undefined
      : registerWrites(
          disabled || question
            ? {}
            : {
                newIssue: creates ? () => open("createIssue") : undefined,
                comment: issue?.viewer.canComment ? () => open("addComment") : undefined,
                rerunFailed: failedJobs ? () => rerun(true) : undefined,
              },
        ),
  );
  const conflict =
    edit &&
    (edit.conflict ||
      (form !== "addComment" &&
        form !== "setIssueState" &&
        (issue?.updatedAt !== edit.original?.updatedAt ||
          fieldChanged(edit.form, edit.original, issue) ||
          (form === "editIssue" && issue?.cut !== edit.original?.cut) ||
          issue?.labelsMore !== edit.original?.labelsMore ||
          issue?.assigneesMore !== edit.original?.assigneesMore)));
  const original = form === "setIssueState" ? issue : edit?.original;
  const ready =
    edit &&
    (edit.retired
      ? "Check the latest version and edit this draft before submitting again."
      : prepare(edit.form, edit.draft, original));
  const allowed = !issue || (form && editable(form, issue));
  function submit() {
    if (!edit || typeof ready !== "function" || disabled || conflict || !allowed) return;
    const action: Action = {
      edit,
      send: () => ready(forge, checks),
      success: buttons[edit.form][2],
    };
    if (edit.form !== "setIssueState") return send(action);
    const { reason, related, body } = edit.draft;
    ask({
      ...action,
      question: `Close issue #${issue!.number}?`,
      explanation: [
        reason === "duplicate"
          ? "Duplicate of #" + related
          : reason === "completed"
            ? "Completed"
            : "Not planned",
        body && "This comment posts first.",
        body,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }
  const forms: Form[] = issue
    ? [
        "editIssue",
        "addComment",
        "setIssueState",
        "setLabels",
        "setAssignees",
        "setMilestone",
        "addSubIssue",
      ]
    : run
      ? []
      : [];
  const creates = !issue && !run && !pull;
  function frame(controls: ReactNode) {
    return (
      <section
        aria-label={creates ? "New issue" : "Forge actions"}
        className={creates ? "flex flex-col gap-2 px-2.5 empty:hidden" : "contents"}
        onClickCapture={(e) => {
          if (e.detail > 1) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onKeyDownCapture={(e) => {
          if (e.key === "Enter" && (e.repeat || e.nativeEvent.isComposing)) e.preventDefault();
        }}
      >
        {login && !creates && (
          <Slot to="more">
            <p className="px-2 py-1 text-meta text-muted">
              <Revealed controls text={repository.owner + "/" + repository.name + " · @" + login} />
            </p>
          </Slot>
        )}
        <div
          role="status"
          className={cx(
            !creates && "sticky top-0 z-20 rounded-card bg-fill-strong px-3 py-2 empty:hidden",
          )}
        >
          {pending && <p>Sending…</p>}
          {full && <p>Discard a draft before opening another. This folder has 32 drafts.</p>}
          {entry.notice && (
            <p>
              <Revealed controls text={entry.notice} />
            </p>
          )}
          {problem && (
            <p>
              <Revealed controls text={problem} />
            </p>
          )}
          {(entry.stale || (problem && problem !== "Checking sign-in…")) && (
            <Button disabled={!!pending} onClick={reload}>
              Load again
            </Button>
          )}
        </div>
        {controls}
        <Dialog
          title={question?.question}
          open={!!question}
          onOpenChange={(open) => {
            if (!open) ask(undefined);
          }}
          footer={
            <>
              <Button onClick={() => ask(undefined)}>Cancel</Button>
              <Button
                disabled={disabled}
                onClick={() => {
                  if (question) send(question);
                }}
              >
                Confirm
              </Button>
            </>
          }
        >
          <p className="wrap-anywhere text-pretty whitespace-pre-wrap">
            <Revealed controls text={question?.explanation ?? ""} />
          </p>
        </Dialog>
      </section>
    );
  }
  if (pull)
    return (
      <PullActions
        pull={pull}
        checks={checks}
        entry={entry}
        workKey={key}
        frame={frame}
        disabled={disabled}
        asking={!!question}
        send={send}
        ask={ask}
        update={update}
        setFull={setFull}
      >
        {children}
      </PullActions>
    );
  return (
    <>
      {frame(
        <>
          <Slot to="more">
            {creates && (
              <IconButton
                label="New issue"
                tooltip={
                  <>
                    New issue in{" "}
                    <Revealed controls text={`${repository.owner}/${repository.name}`} />
                    {login && <> as @{login}</>}
                  </>
                }
                icon={<Plus />}
                disabled={disabled}
                focusableWhenDisabled
                onClick={() => open("createIssue")}
              />
            )}
            <div className="flex flex-col empty:hidden">
              {forms
                .filter((f) => !issue || editable(f, issue))
                .filter((f) => !fieldForms.has(f))
                .map((f) => (
                  <Button disabled={disabled} key={f} onClick={() => open(f)}>
                    {buttons[f][0]}
                  </Button>
                ))}
              {issue?.viewer.canEdit && issue.state === "closed" && (
                <Button
                  disabled={disabled}
                  onClick={() =>
                    send({
                      success: "Issue reopened.",
                      send: () =>
                        forge.setIssueState({ ...checks, number: issue.number, state: "open" }),
                    })
                  }
                >
                  Reopen
                </Button>
              )}
              {issue?.viewer.canEdit &&
                issue.subIssueItems
                  .slice(0, 50)
                  .filter((s) => s.number !== issue.number)
                  .map(({ number: child }) => (
                    <Button
                      key={child}
                      disabled={disabled}
                      onClick={() =>
                        ask({
                          child,
                          question: `Remove #${child} from the sub-issues of #${issue.number}?`,
                          explanation: `This removes the link and leaves #${child}'s state unchanged.`,
                          success: "Sub-issue removed.",
                          send: () =>
                            forge.removeSubIssue({ ...checks, number: issue.number, child }),
                        })
                      }
                    >
                      Remove #{child}
                    </Button>
                  ))}
              {run?.approval && (
                <Slot to="primary">
                  <Button
                    variant="primary"
                    disabled={disabled}
                    onClick={() => {
                      const approval = run.approval!;
                      ask({
                        question: "Let run #" + run.number + " start?",
                        explanation: [
                          "@" +
                            approval.login +
                            " · " +
                            approval.fork +
                            " · PR #" +
                            approval.number,
                          "Commit · " + run.headCommit,
                          "",
                          approval.files.length ? "Changes in .github" : "No changes in .github.",
                          ...approval.files,
                          "",
                          "This run uses your repository’s minutes and may do what its workflows allow.",
                        ].join("\n"),
                        success: "",
                        send: () =>
                          forge.approveRun({ ...checks, run: run.id, headCommit: run.headCommit }),
                      });
                    }}
                  >
                    Let it run
                  </Button>
                </Slot>
              )}
              {run?.canRerun && (
                <Button disabled={disabled} onClick={() => rerun(false)}>
                  Rerun all jobs
                </Button>
              )}
              {failedJobs && (
                <Slot to="primary">
                  <Button variant="primary" disabled={disabled} onClick={() => rerun(true)}>
                    Rerun failed jobs
                  </Button>
                </Slot>
              )}
              {run?.canCancel && (
                <Slot to="primary">
                  <Button
                    disabled={disabled}
                    onClick={() =>
                      ask({
                        question: `Cancel run #${run.number}?`,
                        explanation: `${run.workflow} · Attempt ${run.attempt}. Cancellation requests a stop.`,
                        success: "Cancellation request accepted.",
                        send: () =>
                          forge.cancelRun({ ...checks, run: run.id, expectedAttempt: run.attempt }),
                      })
                    }
                  >
                    Cancel run
                  </Button>
                </Slot>
              )}
            </div>
          </Slot>
          {edit && creates && (
            <p className="text-meta text-muted">
              <Revealed controls text={`${repository.owner}/${repository.name} · @${login}`} />
            </p>
          )}
          {edit && (
            <FormPlace comment={edit.form === "addComment"}>
              <div
                ref={editor}
                data-forge-form=""
                className={cx("flex flex-col gap-2", !creates && "rounded-card bg-fill p-3")}
                onKeyDown={(e) => formKey(e, submit, dismiss)}
              >
                <Fields
                  key={edit.form}
                  form={edit.form}
                  draft={edit.draft}
                  mismatch={() => {
                    entry.stale = true;
                    ask(undefined);
                    update();
                  }}
                  change={(draft) => {
                    ask(undefined);
                    entry.drafts.set(edit.form, { ...edit, draft, retired: false });
                    update();
                  }}
                  issue={original}
                  login={login}
                  repository={repository}
                />
                {conflict && (
                  <div>
                    <p>Compare your draft to the current version before continuing.</p>
                    <Button
                      disabled={disabled}
                      onClick={() => {
                        const draft =
                          edit.form === "editIssue" && issue && edit.original
                            ? rebase(edit.draft, edit.original, issue)
                            : { ...edit.draft, complete: false };
                        entry.drafts.set(edit.form, {
                          ...edit,
                          original: issue,
                          conflict: false,
                          draft,
                        });
                        update();
                      }}
                    >
                      Use latest version
                    </Button>
                  </div>
                )}
                {typeof ready === "string" && (
                  <p role="status">
                    <Revealed controls text={ready} />
                  </p>
                )}
                <div className="flex gap-2">
                  <Button
                    disabled={disabled || !!conflict || !allowed || typeof ready !== "function"}
                    onClick={submit}
                  >
                    {buttons[edit.form][1]}
                  </Button>
                  <Button onClick={() => dismiss()}>Cancel</Button>
                  <Button disabled={!!pending} onClick={() => dismiss(true)}>
                    Discard draft
                  </Button>
                </div>
              </div>
            </FormPlace>
          )}
        </>,
      )}
      <ItemEdits.Provider
        value={{
          disabled,
          login,
          comment: issue?.viewer.canComment ? () => open("addComment") : undefined,
          commentWaits: textWaits(entry, "addComment"),
          edit: issue && {
            labels: editable("setLabels", issue) ? () => open("setLabels") : undefined,
            assignees: editable("setAssignees", issue) ? () => open("setAssignees") : undefined,
            milestone: editable("setMilestone", issue) ? () => open("setMilestone") : undefined,
            subIssue: editable("addSubIssue", issue) ? () => open("addSubIssue") : undefined,
          },
        }}
      >
        {children}
      </ItemEdits.Provider>
    </>
  );
}
