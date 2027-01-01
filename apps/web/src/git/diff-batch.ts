import type { Outcome } from "../sessions";
import type { Queue } from "./queue";
import type { DiffFile, DiffRequest, GitDiff, GitSource } from "./source";

export interface DiffBatcher {
  /** Reads one file's diff, asked together with the other files asked in the same task. */
  read(session: string, request: DiffRequest, signal: AbortSignal): Promise<Outcome<GitDiff>>;
}

interface Waiting {
  file: DiffFile;
  signal: AbortSignal;
  settle: (outcome: Outcome<GitDiff>) => void;
}

interface Group {
  session: string;
  shape: Omit<DiffRequest, "path" | "oldPath" | "more">;
  waiting: Waiting[];
}

/** Files per request: the first and up to `size - 1` more. A server that answers no `more` gets one file per request from then on. */
export function createDiffBatcher(source: GitSource, queue: Queue, size: number): DiffBatcher {
  const groups = new Map<string, Group>();
  let together = true;

  function send(group: Group) {
    const live = group.waiting.filter((waiting) => !waiting.signal.aborted);
    for (let at = 0; at < live.length; at += together ? size : 1) {
      void ask(group, live.slice(at, at + (together ? size : 1)));
    }
  }

  async function ask(group: Group, batch: Waiting[]) {
    const gone = new AbortController();
    const [first, ...rest] = batch;
    if (!first) return;
    const request: DiffRequest = {
      ...group.shape,
      ...first.file,
      ...(rest.length > 0 ? { more: rest.map((waiting) => waiting.file) } : {}),
    };
    const stop = () => {
      if (batch.every((waiting) => waiting.signal.aborted)) gone.abort();
    };
    for (const waiting of batch) waiting.signal.addEventListener("abort", stop);
    const outcome = await queue
      .run(() => source.diff(group.session, request), gone.signal)
      .finally(() => {
        for (const waiting of batch) waiting.signal.removeEventListener("abort", stop);
      });
    if (!outcome.ok) {
      first.settle(outcome);
      if (rest.length > 0) send({ ...group, waiting: rest });
      return;
    }
    const { more, ...answer } = outcome.value;
    first.settle({ ok: true, value: answer });
    if (rest.length > 0 && more === undefined) together = false;
    const answered = more ?? [];
    rest.forEach((waiting, index) => {
      const value = answered[index];
      if (value === undefined) return;
      waiting.settle(
        "error" in value
          ? { ok: false, failure: { code: value.error.code, message: value.error.message } }
          : { ok: true, value },
      );
    });
    if (answered.length < rest.length) send({ ...group, waiting: rest.slice(answered.length) });
  }

  return {
    read(session, request, signal) {
      const { path, oldPath } = request;
      const shape = {
        side: request.side,
        ...(request.comparison && { comparison: request.comparison }),
        ...(request.commit ? { commit: request.commit } : {}),
        ...(request.ignoreWhitespace ? { ignoreWhitespace: true } : {}),
      };
      const key = JSON.stringify([session, shape]);
      return new Promise((settle) => {
        let group = groups.get(key);
        if (!group) {
          const created: Group = { session, shape, waiting: [] };
          groups.set(key, created);
          group = created;
          queueMicrotask(() => {
            groups.delete(key);
            send(created);
          });
        }
        group.waiting.push({
          file: oldPath === undefined ? { path } : { path, oldPath },
          signal,
          settle,
        });
      });
    },
  };
}
