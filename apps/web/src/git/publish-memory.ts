import type { Outcome } from "../sessions";
import type { PublishDraft } from "./publish";
import type { GitSource, GitStatus, Published, PublishFields } from "./source";
import type { WriteAction } from "./store";

export type PublishEdits = Partial<Record<"title" | "body" | "message", symbol>>;
export interface SavedDraft extends PublishDraft {
  edits: PublishEdits;
  fallback?: string;
  expected?: PublishFields["expected"];
  reused?: number;
}

export function editDraft(form: SavedDraft, fields: Partial<PublishDraft>): SavedDraft {
  const edits = { ...form.edits };
  for (const field of ["title", "body", "message"] as const)
    if (field in fields) edits[field] = Symbol();
  return { ...form, ...fields, edits };
}

export interface Transfer {
  run: string;
  primary: boolean;
  connection: number | null;
  stopping: boolean;
}

interface PublishMemory {
  draft: SavedDraft | null;
  otherDrafts: Map<string, SavedDraft>;
  formState: "closed" | "open" | "unsupported";
  pending: {
    transfer?: Transfer;
    action: WriteAction;
    done: Promise<unknown>;
    onCommit?: (message: string) => void;
    onStep?: (action: WriteAction, status: GitStatus | null, kept?: string) => void;
  } | null;
  pushFailure?: string;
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
    otherDrafts: new Map(),
    formState: "closed",
    pending: null,
    result: null,
  };
  const save = () => {
    if (
      memory.otherDrafts.size ||
      memory.draft ||
      memory.pending ||
      memory.pushFailure ||
      memory.result
    )
      records.set(key, memory);
    else records.delete(key);
  };
  return { memory, save };
}
