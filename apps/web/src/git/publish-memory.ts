import type { Outcome } from "../sessions/project-actions";
import type { PublishDraft } from "./publish";
import type { GitSource, Published } from "./source";
import type { WriteAction } from "./store";

interface PublishMemory {
  draft: PublishDraft | null;
  open: boolean;
  pending: { action: WriteAction; done: Promise<unknown> } | null;
  result: Outcome<Published> | null;
}

const windows = new WeakMap<GitSource, Map<string, PublishMemory>>();

export function publishMemory(source: GitSource, session: string) {
  let records = windows.get(source);
  if (!records) {
    records = new Map();
    windows.set(source, records);
  }
  const key = JSON.stringify([source.machine(), session]);
  const memory: PublishMemory = records.get(key) ?? {
    draft: null,
    open: false,
    pending: null,
    result: null,
  };
  const save = () => {
    if (memory.draft || memory.pending || memory.result) records.set(key, memory);
    else records.delete(key);
  };
  return { memory, save };
}
