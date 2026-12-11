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
import type { DiffRequest, GitRepository, GitSource, GitStatus, WriteResult } from "./source";

export type WriteAction = "stage" | "unstage" | "commit" | "fetch" | "pull" | "push";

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

export interface GitSnapshot {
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
  let snapshot: GitSnapshot = {
    status: loadingStatus,
    running: null,
    notice: null,
    commitFailure: null,
    message: getCommitDraft(session),
    chosen: null,
    diff: { kind: "none" },
  };
  const listeners = new Set<() => void>();
  const waiting = new Set<() => void>();
  let disposed = false;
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

  function set(patch: Partial<GitSnapshot>) {
    snapshot = { ...snapshot, ...patch };
    for (const listener of listeners) listener();
    if (snapshot.status.kind !== "loading") {
      for (const resolve of waiting) resolve();
    }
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
    set({
      running: action,
      notice: null,
      ...(action === "commit" ? { commitFailure: null } : {}),
    });
    const outcome = await send();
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
    if (attached === 1) {
      agentWasRunning = null;
      connectionSeen = source.connection();
      const onFocus = () => requestRead();
      const onConnection = () => {
        const now = source.connection();
        const before = connectionSeen;
        connectionSeen = now;
        if (now !== null && now !== before) requestRead();
      };
      window.addEventListener("focus", onFocus);
      const stopConnection = source.subscribeConnection(onConnection);
      removeListeners = () => {
        window.removeEventListener("focus", onFocus);
        stopConnection();
      };
    }
    requestRead();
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
      set({ message: text });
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
      const allowed = current !== null && commitAvailability(current, message, moment()).enabled;
      const outcome = await write(
        "commit",
        allowed,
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
      removeListeners?.();
      removeListeners = null;
      attached = 0;
      listeners.clear();
      for (const resolve of waiting) resolve();
    },
  };
}
