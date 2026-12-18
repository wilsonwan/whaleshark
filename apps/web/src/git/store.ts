import { editDraft, publishMemory, type PublishEdits, type SavedDraft } from "./publish-memory";
import { pullRequestReads } from "./pull-request-reads";
import {
  diagnostic,
  initialDraft,
  offerPublish,
  publishAvailability,
  publishFields,
  validBase,
  type PublishDraft,
  type PullRequestState,
} from "./publish";
import { errorCode } from "@whaleshark/protocol";
import type { Failure, Outcome } from "../sessions/project-actions";
import { getCommitDraft, setCommitDraft } from "./drafts";
import {
  commitAvailability,
  committedText,
  diffContent,
  fetchAvailability,
  fetchedText,
  fileLists,
  isClean,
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
  DiffRequest,
  GitRepository,
  GitSource,
  GitStatus,
  Suggestion,
  WriteResult,
} from "./source";

export type WriteAction = "stage" | "unstage" | "commit" | "fetch" | "pull" | "push" | "publish";

export type StatusState =
  | { kind: "loading" }
  | { kind: "shown"; status: GitStatus }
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
  readingConnection?: number | null;
  form: SavedDraft | null;
  suggestion: SuggestionState | null;
  publishFailure: NoticeLine | null;
  status: StatusState;
  running: WriteAction | null;
  notice: NoticeLine | null;
  commitFailure: NoticeLine | null;
  message: string;
  chosen: FileRow | null;
  diff: DiffState;
}

export interface GitStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => GitSnapshot;
  /**
    Called while the view is shown. It reads the status now, and until the returned function
    is called it reads again when the window gains focus and when the app connects again.
  */
  attach: () => () => void;
  isAttached: () => boolean;
  /** A turn that ends reads the status again. */
  observeSession: (agentRunning: boolean) => void;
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
  commit: () => Promise<void>;
  fetch: () => Promise<void>;
  pull: () => Promise<void>;
  push: () => Promise<void>;
  dispose: () => void;
}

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
    notice: null,
    commitFailure: null,
    message: getCommitDraft(session),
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

  function comparisonChanged(patch: Partial<GitSnapshot>) {
    if (patch.form && patch.form.base !== snapshot.form?.base) return true;
    if (patch.reading && patch.reading.branch !== snapshot.reading?.branch) return true;
    if (patch.status?.kind !== "shown") return false;
    const before = repository();
    const after = patch.status.status.repository;
    return (
      !before || !after || before.branch !== after.branch || isClean(before) !== isClean(after)
    );
  }

  function set(patch: Partial<GitSnapshot>) {
    if (
      snapshot.suggestion &&
      snapshot.suggestion.kind !== "unsupported" &&
      (patch.running === "publish" || comparisonChanged(patch))
    )
      patch.suggestion = null;
    snapshot = { ...snapshot, ...patch };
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

  function showPublishResult(onAttach = false) {
    const result = memory.result;
    if (disposed || !attached || machine !== source.machine() || !result) return;
    if (result.ok) {
      reads.invalidate(true);
      const { created, pullRequest, pushed } = result.value;
      const text = `${created ? "Opened" : "Pushed to"} #${pullRequest.number}.`;
      set({
        running: null,
        form: null,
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
    } else {
      set({ running: null, publishFailure: noticeLine(diagnostic(result.failure.message), true) });
      if (!result.failure.code && !onAttach) reads.request("show");
    }
    if (!onAttach && source.connection() !== null) requestRead();
  }

  if (memory.pending) {
    const { action, done } = memory.pending;
    void done.then(() => {
      if (disposed || machine !== source.machine()) return;
      if (action === "publish") showPublishResult();
      else {
        set({ running: null });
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
      offerPublish(snapshot) &&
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
    set({
      running: "publish",
      notice: null,
      publishFailure: null,
    });
    const pending = source.publish(session, publishFields(repo, form));
    memory.pending = { action: "publish", done: pending };
    save();
    const result = await pending;
    memory.pending = null;
    memory.result = result;
    if (result.ok) {
      memory.formState = "closed";
      memory.draft = null;
    }
    save();
    showPublishResult();
  }

  function readDiff(row: FileRow, quiet: boolean) {
    const staged = row.list === "staged";
    const request: DiffRequest = {
      path: row.path,
      ...(staged && row.oldPath !== undefined ? { oldPath: row.oldPath } : {}),
      side: staged ? "staged" : "unstaged",
    };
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

  function applyStatus(status: GitStatus, extra: Partial<GitSnapshot> = {}) {
    const patch: Partial<GitSnapshot> = { ...extra, status: { kind: "shown", status } };
    const toRead = reconcileChosen(status, patch);
    set(patch);
    if (toRead) readDiff(toRead, true);
  }

  function startRead() {
    reading = true;
    readAgain = false;
    const sentAt = ++statusClock;
    void source.status(session).then((outcome) => {
      reading = false;
      if (disposed) return;
      if (sentAt > appliedStatusTime) {
        appliedStatusTime = sentAt;
        if (outcome.ok) {
          applyStatus(outcome.value);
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

  function requestRead() {
    if (disposed) return;
    if (reading) readAgain = true;
    else startRead();
  }

  async function write<T extends WriteResult>(
    action: WriteAction,
    allowed: boolean,
    send: () => Promise<Outcome<T>>,
    succeeded: (value: T) => string | null,
  ): Promise<Outcome<T> | null> {
    if (disposed || !allowed) return null;
    if (action === "commit") refusedFor = null;
    set({
      running: action,
      notice: null,
      ...(action === "commit" ? { commitFailure: null } : {}),
    });
    const done = send();
    memory.pending = { action, done };
    save();
    const outcome = await done;
    memory.pending = null;
    save();
    const answeredAt = ++statusClock;
    if (disposed) return outcome;
    if (!outcome.ok) {
      const failure = noticeLine(outcome.failure.message, true);
      set(
        action === "commit"
          ? { running: null, commitFailure: failure }
          : { running: null, notice: failure },
      );
      requestRead();
      return outcome;
    }
    const text = succeeded(outcome.value);
    const extra: Partial<GitSnapshot> = {
      running: null,
      ...(text === null ? {} : { notice: noticeLine(text, false) }),
    };
    const { status } = outcome.value;
    if (status === null) {
      set(extra);
      requestRead();
    } else {
      appliedStatusTime = answeredAt;
      applyStatus(status, extra);
    }
    return outcome;
  }

  const writable = () => repository() !== null && writeAvailability(moment()).enabled;

  function attach() {
    if (disposed) return () => {};
    attached++;
    showPublishResult(true);
    if (attached === 1) {
      agentWasRunning = null;
      connectionSeen = source.connection();
      const onFocus = () => {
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
      memory.draft ??= { ...initialDraft(snapshot.reading), edits: {} };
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
      if (!memory.result || disposed || !attached) return;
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
      if (ended && attached > 0) requestRead();
    },
    refresh: requestRead,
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
    setMessage: (text) => {
      setCommitDraft(session, text);
      set({ message: text, ...(refusedFor !== null && { commitFailure: null }) });
      refusedFor = null;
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
        () => source.stage(session, { paths: pathsOf(row) }),
        () => null,
      );
    },
    unstage: async (row) => {
      await write(
        "unstage",
        writable(),
        () => source.unstage(session, { paths: pathsOf(row) }),
        () => null,
      );
    },
    stageAll: async () => {
      await write(
        "stage",
        writable(),
        () => source.stage(session, { all: true }),
        () => null,
      );
    },
    unstageAll: async () => {
      await write(
        "unstage",
        writable(),
        () => source.unstage(session, { all: true }),
        () => null,
      );
    },
    commit: async () => {
      const current = repository();
      const { message } = snapshot;
      const availability = current === null ? null : commitAvailability(current, message, moment());
      if (availability && !availability.enabled && snapshot.running === null && !disposed) {
        set({ commitFailure: noticeLine(availability.reason, true) });
        refusedFor = availability.reason;
        return;
      }
      const outcome = await write(
        "commit",
        availability?.enabled === true,
        () => source.commit(session, message),
        (value) => committedText(value.commit),
      );
      if (outcome?.ok && getCommitDraft(session) === message) {
        setCommitDraft(session, "");
        if (!disposed) set({ message: "" });
      }
    },
    fetch: async () => {
      await write(
        "fetch",
        repository() !== null && fetchAvailability(moment()).enabled,
        () => source.fetch(session),
        () => fetchedText,
      );
    },
    pull: async () => {
      const current = repository();
      await write(
        "pull",
        current !== null && pullAvailability(current, moment()).enabled,
        () => source.pull(session),
        pulledText,
      );
    },
    push: async () => {
      const current = repository();
      await write(
        "push",
        current !== null && pushAvailability(current, moment()).enabled,
        () => source.push(session),
        pushedText,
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
