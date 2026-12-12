import type { Outcome } from "../sessions/project-actions";
import type { PublishDraft } from "./publish";
import type { GitSource, Published } from "./source";

export interface PublishMemory {
  draft: PublishDraft | null;
  open: boolean;
  pending: Promise<Outcome<Published>> | null;
  result: Outcome<Published> | null;
}

const windows = new WeakMap<GitSource, Map<string, PublishMemory>>();

export function publishMemory(source: GitSource, session: string): PublishMemory {
  let records = windows.get(source);
  if (!records) {
    records = new Map();
    windows.set(source, records);
  }
  const key = JSON.stringify([source.machine(), session]);
  let record = records.get(key);
  if (!record) {
    record = { draft: null, open: false, pending: null, result: null };
    records.set(key, record);
  }
  return record;
}
