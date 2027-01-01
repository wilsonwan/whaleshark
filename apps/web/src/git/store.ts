import {
  editDraft,
  publishMemory,
  type PublishEdits,
  type SavedDraft,
  type Transfer,
} from "./publish-memory";
import { pullRequestReads } from "./pull-request-reads";
import {
  diagnostic,
  initialDraft,
  offerPublish,
  publishAvailability,
  publishFields,
  reviewedCheckout,
  checkoutChanged,
  validBase,
  type PublishDraft,
  type PullRequestState,
} from "./publish";
import { errorCode } from "@whaleshark/protocol";
import {
  appFailures,
  newKey,
  type Failure,
  type Outcome,
  failed,
  mayHaveArrived,
} from "../sessions";
import { getCommitDraft, setCommitDraft } from "./drafts";
import {
  bulkStageAvailability,
  commitAvailability,
  committedText,
  diffContent,
  fetchAvailability,
  fetchedText,
  fileLists,
  leftOutPaths,
  movedText,
  newBranchAvailability,
  titleAndBody,
  nothingToCommit,
  diffRequest,
  pathsOf,
  pullAvailability,
  pulledText,
  pushAvailability,
  pushedText,
  writeAvailability,
  type DiffContent,
  type FileRow,
  type Moment,
} from "./model";
import type {
  BranchTarget,
  GitRepository,
  GitSource,
  RepositoryFields,
  RepositoryOwners,
  GitStatus,
  Published,
  PublishFields,
  Suggestion,
  WriteResult,
} from "./source";

export type WriteAction =
  | "stage"
  | "unstage"
  | "commit"
  | "fetch"
  | "pull"
  | "push"
  | "putOnGitHub"
  | "publish"
  | "switchBranch"
  | "branch"
  | "commitOnBranch";

export type StatusState =
  | { kind: "loading" }
  | { kind: "shown"; status: GitStatus; refreshing?: true }
  | { kind: "failed"; failure: Failure; lastShown: GitStatus | null };

export type DiffState =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "shown"; content: Exclude<DiffContent, { kind: "no-change" }> }
  | { kind: "no-change" }
  | { kind: "failed"; failure: Failure };

/** A new `id` makes a screen reader announce the same text again. */
export interface NoticeLine {
  id: number;
  text: string;
  failed: boolean;
}

export type SuggestionState =
  | { kind: "waiting" }
  | { kind: "ready"; value: Suggestion }
  | { kind: "failed"; message: string }
  | { kind: "unsupported" };

export interface GitSnapshot extends PullRequestState {
  creating?: RepositoryFields["checkout"];
  readingConnection?: number | null;
  form: SavedDraft | null;
  suggestion: SuggestionState | null;
  publishFailure: NoticeLine | null;
  status: StatusState;
  running: WriteAction | null;
  stop?: { primary: boolean; press: () => void } | null;
  notice: NoticeLine | null;
  commitFailure: NoticeLine | null;
  message: string;
  /** Whether a text for the commit is being written. */
  writing: boolean;
  /** False when this server cannot write the text or start a branch. */
  writes: boolean;
  /** What the person typed and a written text took the place of. */
  replaced: string | null;
  /** Whether the branch has files that the main branch has not. Null until that is known. */
  differs: boolean | null;
  chosen: FileRow | null;
  diff: DiffState;
}

export interface GitStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => GitSnapshot;
  /**
    Called while the view is shown. It reads the status now, and until the returned function
    is called it reads again when the window gains focus and when the app connects again.
    A view that does not show the commit message says so, and none is written for it.
  */
  attach: (options?: { showsMessage: boolean }) => () => void;
  isAttached: () => boolean;
  /** A turn that ends reads the status again. */
  observeSession: (agentRunning: boolean) => void;
  /** Reads the status again. A message is written only while an attached view shows it. */
  refresh: () => void;
  /** Reads the status again after a failed read, showing it as loading. */
  retry: () => void;
  afterFirstRead: () => Promise<void>;
  setMessage: (text: string) => void;
  choose: (row: FileRow | null) => void;
  readPullRequest: (reason: "directory" | "force" | "retry") => void;
  canPublish: () => boolean;
  canRefreshPullRequest: () => boolean;
  openPublish: () => void;
  generate: (confirmed?: PublishEdits) => Promise<void>;
  editPublish: (fields: Partial<PublishDraft>) => void;
  cancelPublish: () => void;
  acknowledgePublish: () => void;
  publish: () => Promise<void>;
  retryDiff: () => void;
  stage: (row: FileRow) => Promise<void>;
  unstage: (row: FileRow) => Promise<void>;
  stageAll: () => Promise<void>;
  unstageAll: () => Promise<void>;
  /** Stages the files that all leaves out, with every other change when nothing is staged. */
  includeLeftOut: () => Promise<void>;
  /** Writes the text of the commit again, also over what the person typed. */
  writeMessage: () => Promise<void>;
  undoWritten: () => void;
  /** Commits what is staged, or every change when nothing is. */
  commit: () => Promise<void>;
  commitAndPush: () => Promise<void>;
  /** Makes a branch that is named after the message and commits there, without a push. */
  commitOnNewBranch: () => Promise<void>;
  /** Commits, pushes and opens the pull request, with a written title and description. */
  publishNow: () => Promise<void>;
  branches: () => ReturnType<GitSource["branches"]>;
  switchBranch: (branch: BranchTarget) => Promise<Outcome<WriteResult> | null>;
  startBranch: () => Promise<void>;
  fetch: () => Promise<void>;
  pull: () => Promise<void>;
  offersGitHub: (repository: GitRepository) => boolean;
  owners: () => Promise<Outcome<RepositoryOwners>>;
  cancelCreation: () => void;
  putOnGitHub: (fields: RepositoryFields) => Promise<void>;
  push: (primary?: boolean) => Promise<void>;
  dispose: () => void;
}

const checkoutMoved = "The checkout changed. Refresh and try again.";

const loadingStatus: StatusState = { kind: "loading" };

export function createGitStore(source: GitSource, session: string): GitStore {
  const machine = source.machine();
  const { memory, save } = publishMemory(source, session);
  let snapshot: GitSnapshot = {
    suggestion: memory.formState === "unsupported" ? { kind: "unsupported" } : null,
    form: memory.formState === "closed" ? null : memory.draft,
    publishFailure: null,
    reading: null,
    account: null,
    readError: null,
    status: loadingStatus,
    running: memory.pending?.action ?? null,
    stop: stopFor(memory.pending?.transfer),
    notice: null,
    commitFailure: null,
    message: getCommitDraft(session),
    writing: false,
    writes: true,
    replaced: null,
    differs: null,
    chosen: null,
    diff: { kind: "none" },
  };
  const listeners = new Set<() => void>();
  const waiting = new Set<() => void>();
  let disposed = false;
  let refusedFor: string | null = null;
  let attached = 0;
  let removeListeners: (() => void) | null = null;
  let agentWasRunning: boolean | null = null;
  let connectionSeen: number | null = null;

  let statusClock = 0;
  let appliedStatusTime = 0;
  let reading = false;
  let readAgain = false;
  let diffStamps = 0;
  let noticeIds = 0;
  let typed = snapshot.message !== "";
  let edits = 0;
  let selection = "";
  let selectionVersion = 0;
  let textWanted = false;
  let messageViews = 0;
  let comparedAt = 0;

  function comparisonChanged(patch: Partial<GitSnapshot>) {
    if (patch.form && patch.form.base !== snapshot.form?.base) return true;
    if (patch.reading && patch.reading.branch !== snapshot.reading?.branch) return true;
    if (patch.status?.kind !== "shown") return false;
    const before = repository();
    const after = patch.status.status.repository;
    return (
      !before ||
      !after ||
      before.branch !== after.branch ||
      nothingToCommit(before) !== nothingToCommit(after)
    );
  }

  function set(patch: Partial<GitSnapshot>) {
    if (
      snapshot.suggestion &&
      snapshot.suggestion.kind !== "unsupported" &&
      (patch.running === "publish" || comparisonChanged(patch))
    )
      patch.suggestion = null;
    snapshot = { ...snapshot, ...patch, ...(patch.running === null && { stop: null }) };
    if (refusedFor !== null && patch.status?.kind === "shown") withdrawStaleRefusal();
    for (const listener of listeners) listener();
    if (snapshot.status.kind !== "loading") {
      for (const resolve of waiting) resolve();
    }
  }

  function withdrawStaleRefusal() {
    const current = repository();
    const availability = current && commitAvailability(current, snapshot.message, moment());
    if (availability && !availability.enabled && availability.reason === refusedFor) return;
    refusedFor = null;
    snapshot = { ...snapshot, commitFailure: null };
  }

  const noticeLine = (text: string, failed: boolean): NoticeLine => ({
    id: ++noticeIds,
    text,
    failed,
  });

  const shownStatus = (): GitStatus | null =>
    snapshot.status.kind === "shown" ? snapshot.status.status : null;

  const repository = (): GitRepository | null => shownStatus()?.repository ?? null;

  const moment = (): Moment => ({
    connected: source.connection() !== null,
    running: snapshot.running !== null,
  });

  const reads = pullRequestReads(
    source,
    session,
    () => snapshot,
    (patch) => set(patch.reading ? { ...patch, readingConnection: source.connection() } : patch),
  );

  function showResult(onAttach = false) {
    const result = memory.result;
    if (disposed || !attached || machine !== source.machine() || !result) return;
    if (result.ok) {
      reads.invalidate(true);
      const { created, pullRequest, pushed } = result.value;
      const text = `${created ? "Opened" : "Pushed to"} #${pullRequest.number}.`;
      set({
        running: null,
        form: memory.formState === "closed" ? null : memory.draft,
        suggestion: null,
        notice: noticeLine(text, false),
        readError: null,
        reading: {
          branch: pushed.branch,
          repository: null,
          suggestedBase: null,
          ...snapshot.reading,
          linkedRepository: created ? null : snapshot.reading?.linkedRepository,
          upstream: true,
          pullRequest,
        },
      });
    } else if (result.failure.code === errorCode.gitInterrupted) {
      set({ running: null, notice: noticeLine(result.failure.message, false) });
    } else {
      set({ running: null, publishFailure: noticeLine(diagnostic(result.failure.message), true) });
      if (!result.failure.code && !onAttach) reads.request("show");
    }
    if (!onAttach && source.connection() !== null) requestRead();
  }

  function showPushFailure() {
    if (memory.pushFailure === undefined) return;
    set({ notice: noticeLine(memory.pushFailure, true) });
  }

  showPushFailure();
  if (memory.pending) {
    memory.pending.onCommit = clearCommittedDraft;
    memory.pending.onStep = showStep;
    const { action, done } = memory.pending;
    void done.then(() => {
      if (disposed || machine !== source.machine()) return;
      if (action === "publish" || (attached && memory.result)) showResult();
      else {
        set({ running: null });
        showPushFailure();
        if (attached && source.connection() !== null) requestRead();
      }
    });
  }

  function canPublish() {
    const repo = repository();
    return (
      !disposed &&
      machine === source.machine() &&
      !!repo &&
      offerPublish(snapshot, repo) &&
      publishAvailability(repo, moment(), snapshot).enabled
    );
  }

  const stopSuggestion = source.subscribeConnection(() => {
    if (snapshot.suggestion && snapshot.suggestion.kind !== "unsupported")
      set({ suggestion: null });
  });

  async function generate(confirmed: PublishEdits = {}) {
    const repo = repository();
    const { form, suggestion, running } = snapshot;
    if (
      disposed ||
      machine !== source.machine() ||
      source.connection() === null ||
      !repo ||
      !form ||
      !validBase(form.base) ||
      running === "publish" ||
      suggestion?.kind === "waiting" ||
      suggestion?.kind === "unsupported"
    )
      return;
    const { base, commit } = publishFields(repo, form);
    const request = { kind: "waiting" } as const;
    set({ suggestion: request });
    const result = await source.generate(session, {
      ...(base ? { base } : {}),
      includeChanges: !!commit,
    });
    const current = snapshot.form;
    if (snapshot.suggestion !== request || !current) return;
    if (!result.ok) {
      if (result.failure.code === errorCode.unsupported) {
        memory.formState = "unsupported";
        set({ suggestion: { kind: "unsupported" } });
      } else {
        set({ suggestion: { kind: "failed", message: diagnostic(result.failure.message) } });
      }
      return;
    }
    const { title, body } = result.value;
    const { edits } = current;
    memory.draft = {
      ...current,
      fallback: current.fallback || result.value.base,
      ...(edits.title === confirmed.title ? { title } : {}),
      ...(edits.body === confirmed.body ? { body } : {}),
      ...(commit && !edits.message ? { message: title } : {}),
    };
    set({ form: memory.draft, suggestion: { kind: "ready", value: result.value } });
  }

  async function publish() {
    const repo = repository();
    const { form } = snapshot;
    if (
      disposed ||
      source.machine() !== machine ||
      !repo ||
      !form ||
      !publishAvailability(repo, moment(), snapshot, form).enabled
    )
      return;
    const fields = publishFields(repo, form);
    const result = await sendPublish(publishChanges(fields), form);
    if (result.ok && fields.commit && !disposed) set({ replaced: null });
  }

  async function checkedStageStatus(
    expected?: Pick<GitRepository, "root" | "branch" | "head">,
  ): Promise<Outcome<GitStatus>> {
    const latest = await source.status(session);
    if (!latest.ok) return latest;
    if (source.machine() !== machine)
      return { ok: false, failure: { message: appFailures.connection_lost } };
    const repo = latest.value.repository;
    if (checkoutChanged(repo, expected)) return { ok: false, failure: { message: checkoutMoved } };
    if (repo && repo.counts.conflicted > 0)
      return { ok: false, failure: { message: "Resolve the conflicts first." } };
    return latest;
  }

  async function checkEmptyIndex(
    expected?: Pick<GitRepository, "root" | "branch" | "head">,
  ): Promise<Outcome<GitStatus>> {
    const latest = await checkedStageStatus(expected);
    if (!latest.ok) return latest;
    const repo = latest.value.repository;
    if (!repo?.complete || repo.counts.staged)
      return {
        ok: false,
        failure: { message: "The staged files changed. Review them and try again." },
      };
    return latest;
  }

  async function publishChanges(fields: PublishFields) {
    if (fields.commit?.all && !fields.expected?.index) {
      const latest = await checkEmptyIndex(fields.expected);
      if (!latest.ok) return latest;
    } else if (!source.checksPublish?.()) {
      const latest = await checkedStageStatus(fields.expected);
      if (!latest.ok) return latest;
    }
    return source.publish(session, fields);
  }

  async function sendPublish(pending: Promise<Outcome<Published>>, form?: SavedDraft) {
    set({
      running: "publish",
      notice: null,
      publishFailure: null,
      commitFailure: null,
    });
    memory.pending = { action: "publish", done: pending };
    save();
    const result = await pending;
    memory.pending = null;
    memory.result = result;
    if (result.ok && form && !result.value.created) {
      memory.draft = { ...form, reused: result.value.pullRequest.number };
    } else if (result.ok && form) {
      memory.formState = "closed";
      memory.draft = null;
    }
    save();
    showResult();
    return result;
  }

  function readDiff(row: FileRow, quiet: boolean) {
    const request = diffRequest(row);
    const stamp = ++diffStamps;
    if (!quiet) set({ diff: { kind: "loading" } });
    void source.diff(session, request).then((outcome) => {
      if (disposed || stamp !== diffStamps) return;
      if (!outcome.ok) {
        set({
          diff:
            outcome.failure.code === errorCode.notFound
              ? { kind: "no-change" }
              : { kind: "failed", failure: outcome.failure },
        });
        return;
      }
      const content = diffContent(outcome.value);
      set({ diff: content.kind === "no-change" ? content : { kind: "shown", content } });
    });
  }

  function reconcileChosen(status: GitStatus, patch: Partial<GitSnapshot>): FileRow | null {
    const { chosen } = snapshot;
    if (!chosen) return null;
    if (status.repository === null) {
      diffStamps++;
      patch.chosen = null;
      patch.diff = { kind: "none" };
      return null;
    }
    const found = fileLists(status.repository)[chosen.list].find((row) => row.path === chosen.path);
    if (!found) {
      diffStamps++;
      patch.diff = { kind: "no-change" };
      return null;
    }
    patch.chosen = found;
    return found;
  }

  function commitSelection(repo: GitRepository | null) {
    if (!repo || nothingToCommit(repo)) return "";
    const staged = repo.counts.staged > 0;
    const paths = repo.entries.flatMap((entry) => {
      if (staged && (entry.kind !== "changed" || !entry.staged)) return [];
      if (entry.kind === "untracked" && entry.leftOut) return [];
      return [entry.path, entry.kind === "changed" ? entry.oldPath : null];
    });
    return JSON.stringify([repo.head, staged, paths]);
  }

  function invalidateMessage(patch: Partial<GitSnapshot>) {
    selectionVersion++;
    patch.writing = false;
    if (!typed) patch.message = "";
    textWanted = true;
  }

  function applyStatus(status: GitStatus, extra?: Partial<GitSnapshot>, action?: WriteAction) {
    const patch: Partial<GitSnapshot> = { ...extra, status: { kind: "shown", status } };
    const next = commitSelection(status.repository);
    const changed = next !== selection || action === "stage" || action === "unstage";
    selection = next;
    if (changed) invalidateMessage(patch);
    const toRead = reconcileChosen(status, patch);
    set(patch);
    if (changed || !extra || action === "switchBranch") followStatus();
    if (toRead) readDiff(toRead, true);
  }

  function startRead() {
    reading = true;
    readAgain = false;
    const sentAt = ++statusClock;
    if (snapshot.status.kind === "shown") set({ status: { ...snapshot.status, refreshing: true } });
    void source.status(session).then((outcome) => {
      reading = false;
      if (disposed) return;
      if (sentAt > appliedStatusTime) {
        appliedStatusTime = sentAt;
        if (outcome.ok) {
          applyStatus(outcome.value);
          if (snapshot.reading && snapshot.reading.branch !== outcome.value.repository?.branch)
            reads.request("directory");
        } else {
          const { status } = snapshot;
          const lastShown =
            status.kind === "shown"
              ? status.status
              : status.kind === "failed"
                ? status.lastShown
                : null;
          set({ status: { kind: "failed", failure: outcome.failure, lastShown } });
        }
      }
      if (readAgain) startRead();
    });
  }

  /** Reads and writes what the page needs of the changes that were just read. */
  function followStatus() {
    const repo = repository();
    if (!repo) return;
    if (nothingToCommit(repo)) void compare();
    else if (textWanted && messageViews) void writeText();
    textWanted = false;
  }

  async function compare() {
    const stamp = ++comparedAt;
    const outcome = await source.baseFiles(session);
    if (disposed || stamp !== comparedAt || !outcome.ok) return;
    const { base, files } = outcome.value;
    const repo = repository();
    const left = new Set(repo ? leftOutPaths(repo) : []);
    set({ differs: base === null || files.some(({ path }) => !left.has(path)) });
  }

  async function writeText(asked = false) {
    const repo = repository();
    if (disposed || !repo || nothingToCommit(repo) || snapshot.writing || (typed && !asked)) return;
    if (!snapshot.writes || source.connection() === null) return;
    const version = selectionVersion;
    const before = edits;
    set({ writing: true, ...(asked && { commitFailure: null }) });
    const outcome = await source.writeMessage(session, repo.counts.staged > 0);
    if (disposed || version !== selectionVersion) return;
    if (!outcome.ok) {
      const { code, message } = outcome.failure;
      const writes = code !== errorCode.unknownMethod;
      set({
        writing: false,
        writes,
        ...(asked && writes && { commitFailure: noticeLine(message, true) }),
      });
      return;
    }
    const { body } = outcome.value;
    const message = outcome.value.message + (body ? "\n\n" + body : "");
    if (before !== edits || message === "") return set({ writing: false });
    const replaced = typed && snapshot.message !== message ? snapshot.message : snapshot.replaced;
    typed = false;
    setCommitDraft(session, "");
    set({ writing: false, message, replaced: replaced || null });
  }

  function editMessage(text: string) {
    edits++;
    typed = text !== "";
    setCommitDraft(session, text);
    set({ message: text, replaced: null, ...(refusedFor !== null && { commitFailure: null }) });
    refusedFor = null;
  }

  function finishCommit(message: string) {
    clearCommittedDraft(message);
    if (disposed) memory.pending?.onCommit?.(message);
  }

  function clearCommittedDraft(message: string) {
    if (getCommitDraft(session) === message) setCommitDraft(session, "");
    if (disposed) return;
    if (snapshot.message !== message) return set({ replaced: null });
    typed = false;
    set({ message: "", replaced: null });
    textWanted = true;
  }

  /** Goes on with the next part of a run, also for the store that shows the session by now. */
  function nextPart(action: WriteAction, status: GitStatus | null, kept?: string) {
    if (memory.pending) memory.pending.action = action;
    if (disposed) memory.pending?.onStep?.(action, status, kept);
    else showStep(action, status, kept);
  }

  /** `kept` is the text of the commit, which stays in the field until the commit is made. */
  function showStep(action: WriteAction, status: GitStatus | null, kept?: string) {
    if (disposed || machine !== source.machine()) return;
    const patch: Partial<GitSnapshot> = {
      running: action,
      stop: stopFor(memory.pending?.transfer),
    };
    if (kept !== undefined && (snapshot.message === "" || snapshot.message === kept)) {
      edits++;
      typed = true;
      patch.message = kept;
    }
    if (status) {
      appliedStatusTime = ++statusClock;
      applyStatus(status, patch);
    } else set(patch);
  }

  async function sendCommit(repo: GitRepository, message: string) {
    const { root, branch, head, index } = repo;
    let checkout = { root, branch, head, ...(index && { index }) };
    const all = repo.counts.staged === 0;
    const autoStage = all && source.canAutoStage?.();
    if (all && (!autoStage || !index)) {
      const latest = await checkEmptyIndex(checkout);
      if (!latest.ok) return latest;
      if (!autoStage) {
        const staged = await stageBefore(repo);
        if (!staged.ok) return staged;
        if (staged.value.expected) checkout = staged.value.expected;
      }
    }
    if (source.machine() !== machine) return failed<never>(appFailures.connection_lost);
    return source.commit(session, message, autoStage, checkout);
  }

  /** The status when it still stands where `repo` does, with the same files staged. */
  async function sameCheckout(repo: GitRepository, status: GitStatus | null) {
    const latest = status ? { ok: true as const, value: status } : await source.status(session);
    if (!latest.ok) return latest;
    if (source.machine() !== machine) return failed<never>(appFailures.connection_lost);
    const now = latest.value.repository;
    if (!now || checkoutChanged(now, repo)) return failed<never>(checkoutMoved);
    const same =
      repo.index && now.index ? repo.index === now.index : repo.counts.staged === now.counts.staged;
    return same ? latest : failed<never>("The staged files changed. Review them and try again.");
  }

  async function newBranch(hint: string) {
    const made = await source.startBranch(session, hint);
    if (!made.ok && made.failure.code === errorCode.unknownMethod && !disposed)
      set({ writes: false });
    return made;
  }

  async function commitOnNewBranch() {
    const current = repository();
    const { message, writes } = snapshot;
    if (!current) return;
    let branch = "";
    const outcome = await write(
      "commitOnBranch",
      newBranchAvailability(current, message, moment(), writes).enabled,
      async () => {
        const before = await sameCheckout(current, null);
        if (!before.ok) return before;
        const made = await newBranch(titleAndBody(message).title);
        if (!made.ok) return made;
        branch = made.value.branch;
        const moved = { ...current, branch };
        setCommitDraft(session, getCommitDraft(session) || message);
        nextPart("commit", made.value.status, message);
        const after = await sameCheckout(moved, made.value.status);
        const result = after.ok ? await sendCommit(moved, message) : after;
        if (result.ok) {
          finishCommit(message);
          return result;
        }
        const { failure } = result;
        const text =
          failure.message === checkoutMoved
            ? checkoutMoved
            : movedText(branch, failure.message, mayHaveArrived(failure));
        if (disposed) memory.pushFailure = text;
        return { ok: false as const, failure: { ...failure, message: text } };
      },
      (value) => committedText(value.commit, branch),
    );
    if (!outcome?.ok || disposed) return;
    reads.invalidate();
    reads.request("directory");
  }

  async function commit(push: boolean) {
    const current = repository();
    const { message } = snapshot;
    const availability = current === null ? null : commitAvailability(current, message, moment());
    if (availability && !availability.enabled && snapshot.running === null && !disposed) {
      set({ commitFailure: noticeLine(availability.reason, true) });
      refusedFor = availability.reason;
      return;
    }
    if (!current) return;
    const { branch } = current;
    await write(
      "commit",
      availability?.enabled === true,
      async () => {
        const result = await sendCommit(current, message);
        if (!result.ok) return result;
        finishCommit(message);
        if (!push || source.machine() !== machine) return result;
        const { status } = result.value;
        const repo = status?.repository;
        const changed =
          !branch ||
          !repo ||
          repo.root !== current.root ||
          repo.branch !== branch ||
          repo.head !== result.value.commit;
        if (
          !changed &&
          !pushAvailability(repo, { connected: source.connection() !== null, running: false })
            .enabled
        )
          return result;
        const transfer = startTransfer("push", true);
        if (memory.pending && transfer) memory.pending.transfer = transfer;
        nextPart("push", status);
        if (changed)
          return failed<never>(
            "Committed, but the repository, branch or commit changed. Nothing was pushed.",
          );
        const pushed = await source.push(session, transfer?.run, {
          root: current.root,
          branch,
          head: result.value.commit,
        });
        return pushed.ok
          ? { ...result, value: { ...result.value, status: pushed.value.status } }
          : pushed;
      },
      (value) => (push ? null : committedText(value.commit)),
    );
  }

  async function publishNow() {
    const repo = repository();
    const { message } = snapshot;
    if (disposed || !repo || !canPublish()) return;
    const clean = nothingToCommit(repo);
    const availability = clean ? null : commitAvailability(repo, message, moment());
    if (availability && !availability.enabled) {
      set({ commitFailure: noticeLine(availability.reason, true) });
      refusedFor = availability.reason;
      return;
    }
    const expected = reviewedCheckout(repo, snapshot.reading);
    const base = snapshot.reading?.suggestedBase ?? undefined;
    const work = async (): Promise<Outcome<Published>> => {
      const proposal = await source.generate(session, {
        ...(base && { base }),
        includeChanges: !clean,
      });
      if (!proposal.ok && proposal.failure.code !== errorCode.unsupported) return proposal;
      if (!base && !proposal.ok)
        return { ok: false, failure: { message: "Choose a base branch in Publish." } };
      const { title, body } = proposal.ok ? proposal.value : titleAndBody(message);
      const result = await publishChanges({
        expected,
        base: base ?? (proposal.ok ? proposal.value.base : undefined),
        title: title.split("\n")[0]!,
        body,
        draft: false,
        ...(clean ? {} : { commit: { message, all: repo.counts.staged === 0 } }),
      });
      if (result.ok && !clean) finishCommit(message);
      return result;
    };
    await sendPublish(work());
  }

  function requestRead() {
    if (disposed) return;
    if (reading) readAgain = true;
    else startRead();
  }

  function refresh() {
    if (messageViews) textWanted = true;
    requestRead();
  }

  function startTransfer(action: WriteAction, primary: boolean): Transfer | undefined {
    if (action !== "push" && action !== "fetch" && action !== "pull") return;
    if (!source.canStop?.()) return;
    return { run: newKey(), primary, connection: source.connection(), stopping: false };
  }

  function stopFor(transfer: Transfer | undefined) {
    if (!transfer || transfer.stopping || !source.stop) return null;
    return {
      primary: transfer.primary,
      press: () => {
        if (
          transfer.stopping ||
          memory.pending?.transfer !== transfer ||
          transfer.connection !== source.connection() ||
          machine !== source.machine()
        )
          return;
        transfer.stopping = true;
        set({ stop: null });
        void source.stop?.(transfer.run).then((result) => {
          if (result.ok || memory.pending?.transfer !== transfer) return;
          transfer.stopping = false;
          set({ stop: stopFor(transfer), notice: noticeLine(result.failure.message, true) });
        });
      },
    };
  }

  async function write<T extends WriteResult>(
    action: WriteAction,
    allowed: boolean,
    send: (run?: string) => Promise<Outcome<T>>,
    succeeded: (value: T) => string | null,
    primary = false,
  ): Promise<Outcome<T> | null> {
    if (disposed || !allowed) return null;
    const commits = action === "commit" || action === "commitOnBranch";
    if (commits) refusedFor = null;
    const transfer = startTransfer(action, primary);
    const run = transfer?.run;
    set({
      stop: stopFor(transfer),
      running: action,
      notice: null,
      ...(commits ? { commitFailure: null } : {}),
    });
    const done = send(run);
    memory.pending = { action, done, ...(transfer && { transfer }) };
    save();
    const outcome = await done;
    const finished = memory.pending.action;
    if (!outcome.ok) {
      if (outcome.failure.code === errorCode.gitInterrupted) memory.result = outcome;
      else if (finished === "push" || finished === "putOnGitHub")
        memory.pushFailure = outcome.failure.message;
    }
    memory.pending = null;
    save();
    const answeredAt = ++statusClock;
    if (disposed) return outcome;
    if (!outcome.ok) {
      const failure = noticeLine(
        outcome.failure.message,
        outcome.failure.code !== errorCode.gitInterrupted,
      );
      if (finished === "switchBranch") set({ running: null });
      else
        set(
          commits && finished !== "push"
            ? { running: null, commitFailure: failure }
            : { running: null, notice: failure },
        );
      requestRead();
      return outcome;
    }
    const text = run ? null : succeeded(outcome.value);
    const extra: Partial<GitSnapshot> = {
      running: null,
      ...(text === null ? {} : { notice: noticeLine(text, false) }),
    };
    const { status } = outcome.value;
    if (status === null) {
      if (action === "stage" || action === "unstage") invalidateMessage(extra);
      set(extra);
      requestRead();
    } else {
      appliedStatusTime = answeredAt;
      applyStatus(status, extra, finished);
    }
    return outcome;
  }

  const writable = () => repository() !== null && writeAvailability(moment()).enabled;

  function staging(repo: GitRepository | null) {
    if (!repo?.index) return {};
    const { root, branch, head, index } = repo;
    return { expected: { root, branch, head, index } };
  }

  async function stageBefore(repo: GitRepository) {
    const change = staging(repo);
    const staged = await source.stage(session, { all: true, ...change });
    if (!staged.ok) return staged;
    if (change.expected) {
      const index = staged.value.status?.repository?.index;
      if (!index) return { ok: false as const, failure: { message: "Refresh and try again." } };
      change.expected = { ...change.expected, index };
    }
    return { ok: true as const, value: change };
  }

  async function bulk(action: "stage" | "unstage" | "include") {
    const repo = repository();
    if (!repo) return;
    const paths = action === "include" ? leftOutPaths(repo) : [];
    if (action === "include" && paths.length === 0) return;
    await write(
      action === "include" ? "stage" : action,
      bulkStageAvailability(repo, moment()).enabled,
      async () => {
        const latest = await checkedStageStatus(repo);
        if (!latest.ok) return latest;
        const current = latest.value.repository;
        if (!current?.complete)
          return {
            ok: false,
            failure: { message: "Git could not check every file for conflicts." },
          };
        if (action !== "include") return source[action](session, { all: true, ...staging(repo) });
        let change = staging(repo);
        if (!nothingToCommit(repo) && current.counts.staged === 0 && !nothingToCommit(current)) {
          const others = await stageBefore(repo);
          if (!others.ok) return others;
          change = others.value;
        }
        return source.stage(session, { paths, ...change });
      },
      () => null,
    );
  }

  function attach({ showsMessage } = { showsMessage: true }) {
    if (disposed) return () => {};
    attached++;
    if (showsMessage) {
      messageViews++;
      textWanted = true;
    }
    showResult(true);
    if (attached === 1) {
      agentWasRunning = null;
      connectionSeen = source.connection();
      const onFocus = () => {
        if (repository()?.counts.staged) {
          const patch: Partial<GitSnapshot> = {};
          invalidateMessage(patch);
          set(patch);
        }
        requestRead();
        reads.request("automatic");
      };
      const onConnection = () => {
        const now = source.connection();
        const before = connectionSeen;
        connectionSeen = now;
        if (source.machine() !== machine) return;
        if (now === null) reads.invalidate();
        if (now !== null && now !== before) {
          if (!snapshot.writes) {
            textWanted = true;
            set({ writes: true });
          }
          requestRead();
          reads.request("show");
        }
      };
      window.addEventListener("focus", onFocus);
      const stopConnection = source.subscribeConnection(onConnection);
      removeListeners = () => {
        window.removeEventListener("focus", onFocus);
        stopConnection();
      };
    }
    if (!reading) startRead();
    reads.request("show");
    let detached = false;
    return () => {
      if (detached) return;
      detached = true;
      if (showsMessage) messageViews--;
      if (--attached === 0) {
        removeListeners?.();
        removeListeners = null;
      }
    };
  }

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    attach,
    readPullRequest: (reason) => reads.request(reason),
    canPublish,
    canRefreshPullRequest: () => !!snapshot.reading?.pullRequest && source.connection() !== null,
    openPublish() {
      if (memory.formState !== "closed" || !canPublish() || !snapshot.reading) return;
      const repo = repository();
      if (!repo?.branch) return;
      const previous = memory.draft?.expected?.branch;
      if (previous !== repo.branch) {
        if (previous && memory.draft) memory.otherDrafts.set(previous, memory.draft);
        memory.draft = memory.otherDrafts.get(repo.branch) ?? null;
        memory.otherDrafts.delete(repo.branch);
      }
      memory.draft = {
        ...(memory.draft ?? {
          ...initialDraft(snapshot.reading),
          fallback: snapshot.reading.suggestedBase ?? undefined,
          edits: {},
        }),
        expected: reviewedCheckout(repo, snapshot.reading),
        reused: undefined,
      };
      memory.formState = "open";
      save();
      set({ form: memory.draft });
      void generate();
    },
    generate,
    editPublish(fields) {
      if (!snapshot.form || snapshot.running === "publish") return;
      memory.draft = editDraft(snapshot.form, fields);
      set({ form: memory.draft });
    },
    acknowledgePublish() {
      if (disposed || !attached) return;
      const pushed = snapshot.notice?.failed && snapshot.notice.text === memory.pushFailure;
      if (!memory.result && !pushed) return;
      if (pushed) delete memory.pushFailure;
      memory.result = null;
      save();
    },
    cancelPublish() {
      if (snapshot.running === "publish") return;
      memory.formState = "closed";
      set({ form: null, publishFailure: null, suggestion: null });
    },
    publish,
    isAttached: () => attached > 0,
    observeSession: (agentRunning) => {
      const ended = agentWasRunning === true && !agentRunning;
      agentWasRunning = agentRunning;
      if (ended && attached > 0) refresh();
    },
    refresh,
    retry: () => {
      if (snapshot.status.kind === "failed") set({ status: loadingStatus });
      requestRead();
    },
    afterFirstRead: () => {
      if (disposed || snapshot.status.kind !== "loading") return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          waiting.delete(done);
          resolve();
        };
        waiting.add(done);
      });
    },
    setMessage: editMessage,
    writeMessage: () => writeText(true),
    undoWritten: () => {
      if (snapshot.replaced !== null) editMessage(snapshot.replaced);
    },
    choose: (row) => {
      if (row === null) {
        diffStamps++;
        set({ chosen: null, diff: { kind: "none" } });
        return;
      }
      set({ chosen: row });
      readDiff(row, false);
    },
    retryDiff: () => {
      if (snapshot.chosen) readDiff(snapshot.chosen, false);
    },
    stage: async (row) => {
      await write(
        "stage",
        writable(),
        () => source.stage(session, { paths: pathsOf(row), ...staging(repository()) }),
        () => null,
      );
    },
    unstage: async (row) => {
      await write(
        "unstage",
        writable(),
        () => source.unstage(session, { paths: pathsOf(row), ...staging(repository()) }),
        () => null,
      );
    },
    stageAll: () => bulk("stage"),
    includeLeftOut: () => bulk("include"),
    unstageAll: () => bulk("unstage"),
    commit: () => commit(false),
    commitAndPush: () => commit(true),
    commitOnNewBranch,
    publishNow,
    branches: () => source.branches(session),
    switchBranch: async (branch) => {
      const outcome = await write(
        "switchBranch",
        source.canSwitch() &&
          writable() &&
          ("create" in branch ? source.canCreateBranch() : !branch.inUse),
        () => source.switchBranch(session, branch),
        () => null,
      );
      if (outcome?.ok && !disposed) {
        reads.invalidate();
        reads.request("directory");
      }
      return outcome;
    },
    startBranch: async () => {
      const hint = titleAndBody(snapshot.message).title || "changes";
      const outcome = await write(
        "branch",
        writable(),
        () => newBranch(hint),
        () => null,
      );
      if (outcome?.ok) reads.request("directory");
    },
    fetch: async () => {
      const current = repository();
      await write(
        "fetch",
        current !== null && fetchAvailability(current, moment()).enabled,
        (run) => source.fetch(session, run),
        () => fetchedText,
      );
    },
    pull: async () => {
      const current = repository();
      await write(
        "pull",
        current !== null && pullAvailability(current, moment()).enabled,
        (run) => source.pull(session, run),
        pulledText,
      );
    },
    offersGitHub: (repo) => !!repo.noRemote && source.supportsGitHubCreation(),
    owners: () => source.owners(session),
    cancelCreation: () => set({ creating: undefined, notice: null }),
    putOnGitHub: async (fields) => {
      const checkout = snapshot.creating;
      if (!checkout) return;
      const current = repository();
      const result = await write(
        "putOnGitHub",
        !!current &&
          pushAvailability(current, moment(), true).enabled &&
          source.supportsGitHubCreation(),
        () => source.putOnGitHub(session, { ...fields, checkout }),
        () => null,
      );
      if (result?.ok) set({ creating: undefined });
    },
    push: async (primary = false) => {
      const current = repository();
      const checkout =
        current?.branch && current.head
          ? { root: current.root, branch: current.branch, head: current.head }
          : undefined;
      if (current?.noRemote && source.supportsGitHubCreation()) {
        if (checkout && pushAvailability(current, moment(), true).enabled)
          set({ creating: checkout, notice: null });
        return;
      }
      await write(
        "push",
        current !== null && pushAvailability(current, moment()).enabled,
        (run) =>
          checkout
            ? source.push(session, run, undefined, checkout)
            : Promise.resolve(failed<never>("Make a commit first.")),
        pushedText,
        primary,
      );
    },
    dispose: () => {
      disposed = true;
      stopSuggestion();
      if (snapshot.suggestion) snapshot = { ...snapshot, suggestion: null };
      reads.invalidate();
      removeListeners?.();
      removeListeners = null;
      attached = 0;
      listeners.clear();
      for (const resolve of waiting) resolve();
    },
  };
}
