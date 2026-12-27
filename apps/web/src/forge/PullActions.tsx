import {
  methods,
  type ForgeChangedFile,
  type ForgePullRequest,
  type ForgeThread,
} from "@whaleshark/protocol";
import { FormPlace, ItemEdits, Slot } from "./ItemFrame";
import {
  useEffectEvent,
  createContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LineSelection } from "../diff";
import { MessageSquareDashed } from "lucide-react";
import { splitId } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { Dialog } from "../ui/Dialog";
import { Checkbox } from "../ui/Checkbox";
import { TitleField, BodyField } from "./Fields";
import { Button } from "../ui/Button";
import { plainText } from "../git";
import { registerWrites, repositoryKey } from "./navigation";
import { asksYou, waitingFor } from "./row-words";
import { useForge } from "./reads";
import { useReviewGuard } from "./review-guard";
import { remember, textWaits, type Work } from "./work";
import type { Action } from "./Writes";
import { useFocusBack } from "./focus-back";
import { formKey } from "./keys";
import type { Request } from "./source";
import {
  matchesSelection,
  canStage,
  newPullEdit,
  pullRequestFor,
  type PullDraft,
  type PullEdit,
  type PullForm,
} from "./pull-draft";
import { Place, PullFields } from "./PullFields";

export const PullTools = createContext<{
  disabled: boolean;
  select?: (anchor: LineSelection) => void;
  viewed: () => void;
  /** Drops the selected lines, or only those of one file. */
  clear: (path?: string) => void;
  loading: (busy: boolean) => void;
  thread: (thread: ForgeThread) => ReactNode;
  /** What brings the pull request nearer to being merged. */
  mergeStep?: { label: ReactNode; primary?: boolean; disabled: boolean; run: () => void };
  /** The comments of the review you started, which GitHub does not have yet. */
  waiting: PullDraft["comments"];
  review: (file: ForgeChangedFile) => { reviewed: boolean; since?: string };
  setReviewed: (file: ForgeChangedFile, reviewed: boolean) => void;
} | null>(null);

const labels = {
  pullComment: ["Post comment", "Comment posted."],
  revertPullRequest: ["Create pull request", ""],
  editPullRequest: ["Save", "Pull request saved."],
  review: ["Submit review", "Review submitted."],
  lineComment: ["Add single comment", "Line comment posted."],
  merge: ["Merge pull request", "Pull request merged."],
  setAutoMerge: ["Enable automatic merging", "Automatic merging enabled."],
  reply: ["Post reply", "Reply posted."],
} as const;

export function PullActions({
  pull: p,
  checks,
  entry,
  workKey,
  frame,
  disabled,
  asking,
  send,
  ask,
  update,
  setFull,
  children,
}: {
  pull: ForgePullRequest;
  checks: Pick<Request<"review">, "repository" | "login">;
  entry: Work;
  workKey: string;
  frame: (controls: ReactNode) => ReactNode;
  disabled: boolean;
  asking: boolean;
  send: (action: Action) => void;
  ask: (action?: Action) => void;
  update: () => void;
  setFull: (full: boolean) => void;
  children: ReactNode;
}) {
  const { work, forge, view, current, scoped } = useForge();
  useReviewGuard(workKey);
  const [form, choose] = useState<PullForm>();
  const [selection, select] = useState<LineSelection>();
  const [loading, setLoading] = useState(false);
  const [seen, viewed] = useState(false);
  const selected = useRef<PullForm>(undefined);
  const returnFocusHere = useFocusBack(form, disabled);
  const editor = useRef<HTMLDivElement>(null);
  const project = splitId(view.project)?.id ?? view.project;
  const repo = repositoryKey(checks.repository);
  const destination = { ...checks, number: p.number };
  const target = { project };
  const open = p.state === "open";
  const active = open || p.state === "draft";
  const merge = open && p.viewer.canMerge && p.mergeMethods.length > 0;
  const saved = form && entry.drafts.get(form);
  const edit = saved && "pull" in saved ? saved : undefined;
  const review = entry.drafts.get("review");
  const pending = review && "pull" in review ? review : undefined;
  const anchored =
    edit && matchesSelection(edit, selection) && (edit.form !== "lineComment" || !loading);
  const request = anchored ? pullRequestFor(edit, p, destination, project) : undefined;
  const [primary, success] =
    edit && edit.form in labels ? labels[edit.form as keyof typeof labels] : labels.reply;
  useLayoutEffect(() => {
    choose(undefined);
  }, [workKey]);
  useLayoutEffect(() => {
    select(undefined);
    viewed(false);
  }, [workKey, p.headCommit, p.base]);
  const refreshDrafts = useEffectEvent(update);
  useLayoutEffect(() => {
    const used = work!.methods;
    const method = used.get(repo);
    if (method && (!p.mergeMethods.includes(method) || (entry.head && entry.head !== p.headCommit)))
      used.delete(repo);
    entry.head = p.headCommit;
    for (const kind of ["merge", "setAutoMerge"] as const) {
      const saved = entry.drafts.get(kind);
      if (!saved || !("pull" in saved) || !saved.draft.method) continue;
      if (
        saved.pull.headCommit !== p.headCommit ||
        saved.pull.base !== p.base ||
        !p.mergeMethods.includes(saved.draft.method)
      ) {
        entry.drafts.set(kind, { ...saved, draft: { ...saved.draft, method: undefined } });
        refreshDrafts();
      }
    }
  }, [work, repo, p, entry]);
  useLayoutEffect(() => {
    selected.current = anchored ? form : undefined;
  }, [form, anchored]);
  useLayoutEffect(() => {
    if (form)
      (
        editor.current?.querySelector<HTMLElement>("[role=combobox],textarea,input") ??
        editor.current?.querySelector("button")
      )?.focus();
  }, [form]);
  useLayoutEffect(() => {
    if (form && !edit) choose(undefined);
  }, [form, edit]);
  function save(next: PullEdit) {
    if (next.form === "revertPullRequest" && entry.pending) return;
    ask(undefined);
    entry.drafts.set(next.form, next);
    update();
  }
  function start(next: PullForm) {
    if (disabled || entry.pending || !current() || asking) return;
    if (next === "revertPullRequest") entry.notice = undefined;
    const method = next === "merge" ? work!.methods.get(repo) : undefined;
    if (
      !entry.drafts.has(next) &&
      !remember(
        work!,
        workKey,
        newPullEdit(next, p, method, next === "lineComment" ? selection : undefined),
      )
    ) {
      setFull(true);
      return;
    }
    const line = entry.drafts.get("lineComment");
    if (
      next === "lineComment" &&
      line?.form === "lineComment" &&
      !line.draft.body &&
      !matchesSelection(line, selection)
    ) {
      save(newPullEdit(next, p, undefined, selection));
    }
    setFull(false);
    returnFocusHere();
    choose(next);
  }
  function dismiss(discard = false) {
    if (form === "revertPullRequest" && entry.pending) return;
    ask(undefined);
    if (discard && form) entry.drafts.delete(form);
    choose(undefined);
  }
  useLayoutEffect(() =>
    scoped
      ? undefined
      : registerWrites(
          disabled || asking
            ? {}
            : {
                comment: () => start("pullComment"),
                review: () => start("review"),
                merge: merge ? () => start("merge") : undefined,
              },
        ),
  );
  function submit() {
    if (!request || disabled || asking) return;
    const action: Action = {
      edit,
      active: () => selected.current === form,
      success,
      send: () => {
        if (request.kind === "merge") {
          work!.methods.set(repo, request.params.method);
        }
        return request.send(forge);
      },
    };
    if (request.kind !== "merge") return send(action);
    const { method, title, message, expectedHead } = request.params;
    const headline = p.commits.find((c) => c.id === expectedHead)?.headline;
    ask({
      ...action,
      question: `Merge pull request #${p.number}?`,
      explanation: [
        checks.repository.owner + "/" + checks.repository.name + " · @" + checks.login,
        "Base " + p.base,
        "Method " + method,
        expectedHead,
        headline,
        title,
        message,
      ]
        .filter(Boolean)
        .join("\n"),
    });
  }
  function stage(params: Request<"lineComment">) {
    if (entry.pending || !current()) return;
    const next = pending ?? newPullEdit("review", p);
    if (!canStage(next, p)) return;
    const { path, side, line, startLine, body, commit } = params;
    const comment = {
      path,
      side,
      line,
      ...(startLine && { startLine }),
      body,
      commit,
      base: p.base,
    };
    entry.drafts.delete("lineComment");
    save({ ...next, draft: { ...next.draft, comments: [...next.draft.comments, comment] } });
    select(undefined);
    choose("review");
  }
  function thread(t: ForgeThread) {
    const params = { ...destination, thread: t.id, resolved: !t.resolved };
    if (!methods["forge.resolveThread"].params.safeParse({ ...params, target }).success)
      return null;
    return (
      <>
        {t.canReply && (
          <Button disabled={disabled} onClick={() => start(`reply:${t.id}`)}>
            Reply
          </Button>
        )}
        {t.canResolve && (
          <Button
            disabled={disabled}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.repeat || e.nativeEvent.isComposing)) e.preventDefault();
            }}
            onClick={(e) =>
              e.detail <= 1 &&
              send({
                success: t.resolved ? "Thread unresolved." : "Thread resolved.",
                send: () => forge.resolveThread(params),
              })
            }
          >
            {t.resolved ? "Unresolve" : "Resolve"}
          </Button>
        )}
      </>
    );
  }
  const mergeable = p.mergeable === "clean" || p.mergeable === "unstable";
  const unmerged = p.state === "open" || p.state === "draft";
  const next =
    unmerged && asksYou(p, checks.login)
      ? "review"
      : merge && mergeable && p.checks.summary !== "failed" && p.review !== "changes-requested"
        ? "merge"
        : null;
  const setDraft = (draft: boolean) =>
    send({
      success: draft ? "Converted to draft." : "Ready for review.",
      send: () => forge.setDraft({ ...destination, draft }),
    });
  const below = waitingFor(p);
  const mergeLabel = below ? (
    <span className="flex items-center gap-1">
      Merge into{" "}
      <span className="max-w-36 truncate" title={plainText(p.base)}>
        {plainText(p.base)}
      </span>{" "}
      · Waits for #{below.number}
    </span>
  ) : (
    "Merge"
  );
  const mergeStep =
    p.state === "draft"
      ? { label: "Ready for review", run: () => setDraft(false) }
      : open && p.mergeable === "behind"
        ? {
            label: "Update branch",
            run: () =>
              send({
                success: "Updating the branch on GitHub.",
                send: () => forge.updateBranch({ ...destination, expectedHead: p.headCommit }),
              }),
          }
        : merge && mergeable
          ? { label: mergeLabel, primary: !below && next === "merge", run: () => start("merge") }
          : undefined;
  const comments = pending?.draft.comments ?? [];
  const started = comments.length > 0 || !!pending?.draft.body;
  const marks = entry.reviewed?.base === p.base ? entry.reviewed.paths : undefined;
  function fileReview(file: ForgeChangedFile) {
    const mark = marks?.get(file.oldPath ?? file.path);
    if (!mark?.blob || !file.blob) return { reviewed: mark?.commit === p.headCommit };
    const deleted = file.change === "deleted";
    if (mark.deleted === deleted && (deleted || mark.blob === file.blob)) return { reviewed: true };
    return { reviewed: false, since: mark.commit };
  }
  function setReviewed(file: ForgeChangedFile, ticked: boolean) {
    const paths = new Map(marks);
    const path = file.oldPath ?? file.path;
    if (ticked)
      paths.set(path, {
        commit: p.headCommit,
        blob: file.blob,
        deleted: file.change === "deleted",
      });
    else paths.delete(path);
    entry.reviewed = { base: p.base, paths };
    update();
  }
  const close = () =>
    ask({
      question: `Close pull request #${p.number}? It will be closed without merging.`,
      success: "Pull request closed.",
      send: () => forge.setPullRequestState({ ...destination, state: "closed" }),
    });
  return (
    <PullTools.Provider
      value={{
        disabled,
        select: disabled ? undefined : select,
        thread,
        clear: (path) =>
          select((selected) => (path && selected?.path !== path ? selected : undefined)),
        loading: setLoading,
        viewed: () => viewed(true),
        mergeStep: mergeStep && { ...mergeStep, disabled },
        waiting: comments.filter((c) => c.commit === p.headCommit && c.base === p.base),
        review: fileReview,
        setReviewed,
      }}
    >
      {frame(
        <>
          <Slot to="more">
            <div className="flex flex-col">
              <Button disabled={disabled} onClick={() => start("pullComment")}>
                Comment
              </Button>
              {p.state === "merged" && p.viewer.canRevert && (
                <Button disabled={disabled} onClick={() => start("revertPullRequest")}>
                  Revert
                </Button>
              )}
              {p.viewer.canEdit && (
                <Button disabled={disabled} onClick={() => start("editPullRequest")}>
                  Edit
                </Button>
              )}
              {next === "review" ? (
                <Slot to="primary">
                  <Button variant="primary" disabled={disabled} onClick={() => start("review")}>
                    Review
                  </Button>
                </Slot>
              ) : (
                unmerged && (
                  <Button disabled={disabled} onClick={() => start("review")}>
                    Review
                  </Button>
                )
              )}
              {open && (
                <Button disabled={disabled} onClick={() => setDraft(true)}>
                  Convert to draft
                </Button>
              )}
              {merge && !mergeable && (
                <Button disabled={disabled} onClick={() => start("merge")}>
                  {mergeLabel}
                </Button>
              )}
              {p.autoMerge ? (
                <Button
                  disabled={disabled}
                  onClick={() =>
                    send({
                      success: "Automatic merging disabled.",
                      send: () => forge.setAutoMerge({ ...destination, enabled: false }),
                    })
                  }
                >
                  Disable automatic merging
                </Button>
              ) : (
                merge &&
                p.mergeable !== "clean" && (
                  <Button disabled={disabled} onClick={() => start("setAutoMerge")}>
                    Set automatic merging
                  </Button>
                )
              )}
              {active && (
                <Button disabled={disabled} onClick={close}>
                  Close
                </Button>
              )}
              {p.state === "closed" && (
                <Button
                  disabled={disabled}
                  onClick={() =>
                    send({
                      success: "Pull request reopened.",
                      send: () => forge.setPullRequestState({ ...destination, state: "open" }),
                    })
                  }
                >
                  Reopen
                </Button>
              )}
            </div>
          </Slot>
          {selection && (
            <p role="status">
              Selected <Place anchor={selection} />{" "}
              <Button disabled={disabled} onClick={() => start("lineComment")}>
                Comment on selected lines
              </Button>
            </p>
          )}
          {edit?.form === "revertPullRequest" ? (
            <Dialog
              open
              title={`Revert #${p.number}`}
              showClose={!entry.pending}
              onOpenChange={(open) => {
                if (!open) dismiss(true);
              }}
              footer={
                <>
                  <Button disabled={!!entry.pending} onClick={() => dismiss(true)}>
                    Cancel
                  </Button>
                  <Button variant="primary" disabled={disabled || !request} onClick={submit}>
                    {primary}
                  </Button>
                </>
              }
            >
              <TitleField
                readOnly={!!entry.pending}
                title={edit.draft.title}
                change={(title) => save({ ...edit, draft: { ...edit.draft, title } })}
              />
              <BodyField
                label="Description"
                readOnly={!!entry.pending}
                comment={false}
                body={edit.draft.body}
                change={(body) => save({ ...edit, draft: { ...edit.draft, body } })}
              />
              <Checkbox
                label="Draft"
                disabled={!!entry.pending}
                checked={!!edit.draft.asDraft}
                onCheckedChange={(asDraft) => save({ ...edit, draft: { ...edit.draft, asDraft } })}
              />
              {entry.notice && (
                <p role="alert" className="text-error">
                  <Revealed controls text={entry.notice} />
                </p>
              )}
            </Dialog>
          ) : null}
          {edit && edit.form !== "revertPullRequest" && (
            <FormPlace comment={edit.form === "pullComment"}>
              <div
                ref={editor}
                key={edit.form}
                data-forge-form=""
                className="flex flex-col gap-2 rounded-card bg-fill p-3"
                onKeyDown={(e) => formKey(e, submit, dismiss)}
              >
                <PullFields
                  edit={edit}
                  p={p}
                  selection={selection}
                  seen={seen}
                  save={save}
                  disabled={disabled}
                />
                <div className="flex gap-2">
                  <Button disabled={disabled || !request} onClick={submit}>
                    {primary}
                  </Button>
                  {form === "lineComment" && (
                    <Button
                      disabled={disabled || !request || !canStage(pending, p)}
                      onClick={
                        request?.kind === "lineComment" ? () => stage(request.params) : undefined
                      }
                    >
                      {pending ? "Add to review" : "Start a review"}
                    </Button>
                  )}
                  <Button onClick={() => dismiss()}>Cancel</Button>
                  <Button disabled={!!entry.pending} onClick={() => dismiss(true)}>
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
          login: checks.login,
          owner: checks.repository.owner,
          requestReviews:
            active && p.viewer.canRequestReviews
              ? (names, remove, done) =>
                  send({
                    success: "",
                    send: async () => {
                      const result = await forge.requestReviews({
                        ...destination,
                        remove,
                        reviewers: names.filter((name) => !name.includes("/")),
                        teams: names
                          .filter((name) => name.includes("/"))
                          .map((name) => name.split("/")[1]!),
                      });
                      if (result.ok) done?.();
                      return result;
                    },
                  })
              : undefined,
          comment: () => start("pullComment"),
          commentWaits: textWaits(entry, "pullComment"),
          rerunFailed: (run) =>
            send({
              success: "Rerun request accepted.",
              send: () =>
                forge.rerunRun({ ...checks, run, failedOnly: true, pullRequest: p.number }),
            }),
        }}
      >
        {children}
        {started && (
          <section
            aria-label="Your review"
            className="floating-layer sticky bottom-0 z-20 mt-auto flex items-center gap-3 rounded-card px-3.5 py-2 text-small"
          >
            <MessageSquareDashed aria-hidden className="size-4 shrink-0 text-appr-badge-fg" />
            <span className="min-w-0 flex-1">
              {comments.length === 0
                ? "Your review is not sent yet"
                : comments.length === 1
                  ? "1 comment waits to be sent with your review"
                  : `${comments.length} comments wait to be sent with your review`}
            </span>
            {form !== "review" && (
              <Button
                size="small"
                variant="primary"
                disabled={disabled}
                onClick={() => start("review")}
              >
                Finish review
              </Button>
            )}
          </section>
        )}
      </ItemEdits.Provider>
    </PullTools.Provider>
  );
}
