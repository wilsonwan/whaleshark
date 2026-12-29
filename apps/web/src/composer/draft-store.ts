import {
  messageKeySchema,
  pullSourceSchema,
  type PullSource,
  attachmentSchema,
  quotePlaceSchema,
  hideKeys,
  worktreeBaseSchema,
  type Attachment,
  type WorktreeBase,
} from "@whaleshark/protocol";
import {
  commentOf,
  pictureSource,
  withComment,
  withNotes,
  isExcerptKind,
  pickedCommand,
  type Excerpt,
} from "./excerpts";

export interface Place {
  machine: string;
  session: string;
}

export interface StartedFrom {
  source?: PullSource;
  project: string;
  kind: "issue" | "pullRequest";
  number: number;
}

export type DraftFile = Attachment & { restoredBy?: string; note?: string };

export interface SavedDraft extends SavedMessage {
  returnedOnArchive?: true;
  question?: { key: string; length: number; count: number };
  evictedPastes?: string[];
  kept?: readonly SavedMessage[];
}

export interface SavedMessage {
  command?: string;
  /** When it was saved, in milliseconds since the epoch. */
  at: number;
  text: string;
  excerpts?: readonly Excerpt[];
  issue?: { project: string; number: number };
  from?: StartedFrom;
  base?: WorktreeBase;
  project?: string;
  replaces?: {
    item: string;
    text: string;
    restoration?: string;
    command?: string;
    changed?: true;
    offset?: number;
  };
  restored?: NonNullable<SavedMessage["replaces"]> & { previous?: string };
  /** Whether a key in it was masked. */
  hidden?: true;
  interrupted?: { id: string; name: string; kind: Attachment["kind"]; size: number }[];
  pending?: { id: string; pasted: string }[];
  uncertainRemoval?: true;
  /**
   * `since` is when the server had the file, in milliseconds since the epoch. A file of a message
   * that was sent, which `again` tells, does not go away.
   */
  files?: { file: DraftFile; since: number; again?: true; pasted?: string; pasteId?: string }[];
}

export const mostSavedDrafts = 100;
/** In UTF-16 code units, for all drafts together. */
export const mostSavedCharacters = 2_000_000;
/** How much a draft grows, in UTF-16 code units, before the limits are checked again for it. */
export const uncheckedGrowth = 4_000;

function placeIn(prefix: string, key: string): Place | undefined {
  if (!key.startsWith(prefix)) return undefined;
  try {
    const parts: unknown = JSON.parse(key.slice(prefix.length));
    if (!Array.isArray(parts)) return undefined;
    const [machine, session] = parts as unknown[];
    return typeof machine === "string" && typeof session === "string"
      ? { machine, session }
      : undefined;
  } catch {
    return undefined;
  }
}

/** What this device keeps for each place under a prefix. Storage that fails throws. */
export function placeStore(prefix: string) {
  const keyOf = ({ machine, session }: Place) => prefix + JSON.stringify([machine, session]);
  const keys = () =>
    Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index)).filter(
      (key) => key?.startsWith(prefix),
    ) as string[];
  return {
    keyOf,
    keys,
    read: (place: Place) => localStorage.getItem(keyOf(place)),
    write(place: Place, raw: string | null) {
      if (raw === null) localStorage.removeItem(keyOf(place));
      else localStorage.setItem(keyOf(place), raw);
    },
    places: (exclude?: string): Place[] => {
      try {
        return keys().flatMap((key) =>
          exclude && localStorage.getItem(key) === exclude ? [] : (placeIn(prefix, key) ?? []),
        );
      } catch {
        return [];
      }
    },
    /** Calls `listener` when another window of the app changed or removed what is kept. */
    watch: (listener: (place: Place) => void) => {
      const onStorage = ({ key }: StorageEvent) => {
        const place = key === null ? undefined : placeIn(prefix, key);
        if (place) listener(place);
      };
      window.addEventListener("storage", onStorage);
      return () => window.removeEventListener("storage", onStorage);
    },
  };
}

const proofs = placeStore("whaleshark.proof.");

export const proofDrafts = {
  ...proofs,
  write(place: Place, raw: string | null) {
    if (raw) {
      const previous = proofs.read(place)?.length ?? 0;
      const blocks = Math.ceil(raw.length / uncheckedGrowth);
      if (blocks > Math.ceil(previous / uncheckedGrowth)) {
        const reserve = Math.max(0, mostSavedCharacters - savedSize(drafts.keys()));
        const growth =
          blocks * uncheckedGrowth - previous + (previous ? 0 : proofs.keyOf(place).length);
        const probe = "whaleshark.proof-room";
        localStorage.setItem(probe, " ".repeat(growth + reserve));
        localStorage.removeItem(probe);
      }
    }
    proofs.write(place, raw);
  },
};

const drafts = placeStore("whaleshark.draft.");

const record = (value: unknown) =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
const string = (value: unknown) => (typeof value === "string" ? value : undefined);

function itemOf(value: unknown) {
  const { project, number } = record(value) ?? {};
  return typeof project === "string" && typeof number === "number"
    ? { project, number }
    : undefined;
}

/** Older versions of the app saved one `quote`. */
export function excerptsOf({ quote, excerpts }: Record<string, unknown>): Excerpt[] {
  if (typeof quote === "string")
    return [{ kind: "quote", source: "the conversation", text: quote }];
  return (Array.isArray(excerpts) ? (excerpts as unknown[]) : []).flatMap((row) => {
    const { kind, source, text, place, comment } = record(row) ?? {};
    const parsed = quotePlaceSchema.safeParse(place);
    return typeof source === "string" && typeof text === "string"
      ? [
          withComment(
            {
              kind: isExcerptKind(kind) ? kind : "quote",
              source,
              text,
              ...(parsed.success && { place: parsed.data }),
            },
            string(comment) ?? "",
          ),
        ]
      : [];
  });
}

export function draftFileOf(value: unknown): DraftFile | undefined {
  const file = attachmentSchema.safeParse(value);
  if (!file.success) return;
  const restoredBy = string(record(value)?.restoredBy);
  return restoredBy ? { ...file.data, restoredBy } : file.data;
}

export function restoreNotes(excerpts: readonly Excerpt[], files: DraftFile[]) {
  return excerpts.filter(({ kind, source, text }) => {
    if (kind !== "comments") return true;
    const file = files.find((file) => file.kind === "image" && source === pictureSource(file.id));
    if (!file) return true;
    const prefix = file.name + " · ";
    if (!text.startsWith(prefix)) return true;
    file.note = text.slice(prefix.length);
    return false;
  });
}

export function replacedOf(value: unknown): SavedDraft["replaces"] {
  const { item, text, restoration, command, changed, offset } = record(value) ?? {};
  if (typeof item !== "string" || typeof text !== "string") return;
  return {
    item,
    text,
    restoration: string(restoration),
    command: string(command),
    ...(changed === true && { changed: true }),
    ...(typeof offset === "number" && Number.isSafeInteger(offset) && offset > 0 && { offset }),
  };
}

function parse(raw: string) {
  const draft = parseStored(raw);
  if (!draft) return null;
  for (const message of [draft, ...(draft.kept ?? [])]) {
    message.excerpts = restoreNotes(
      message.excerpts ?? [],
      message.files?.map((row) => row.file) ?? [],
    );
  }
  return draft;
}

export function parseStored(raw: string): SavedDraft | null {
  let value: Record<string, unknown> | undefined;
  try {
    value = record(JSON.parse(raw));
  } catch {
    return null;
  }
  const draft = messageOf(value);
  if (!draft) return null;
  const kept = Array.isArray(value?.kept)
    ? (value.kept as unknown[]).flatMap((row) => messageOf(record(row)) ?? [])
    : [];
  const ids = value?.evictedPastes;
  const evictedPastes = Array.isArray(ids)
    ? ids.filter((id): id is string => typeof id === "string")
    : undefined;
  const { key, length, count } = record(value?.question) ?? {};
  const parsed = key && typeof key === "string" ? messageKeySchema.safeParse(key) : undefined;
  const question =
    parsed?.success &&
    typeof length === "number" &&
    Number.isInteger(length) &&
    length >= 0 &&
    length <= draft.text.length &&
    typeof count === "number" &&
    Number.isInteger(count) &&
    count >= 0 &&
    count <= (draft.excerpts?.length ?? 0)
      ? { key: parsed.data, length, count }
      : undefined;
  return {
    ...draft,
    kept,
    evictedPastes,
    question,
    ...(value?.returnedOnArchive === true && { returnedOnArchive: true }),
  };
}

function messageOf(value: Record<string, unknown> | undefined): SavedMessage | null {
  if (typeof value?.text !== "string" || typeof value.at !== "number") return null;
  const from = itemOf(value.from);
  const kind = record(value.from)?.kind;
  const source = pullSourceSchema.safeParse(record(value.from)?.source);
  const base = worktreeBaseSchema.safeParse(value.base);
  const replaces = replacedOf(value.replaces);
  const restored = replacedOf(value.restored);
  const files = (Array.isArray(value.files) ? (value.files as unknown[]) : []).flatMap((row) => {
    const file = draftFileOf(record(row)?.file);
    const since = record(row)?.since;
    const pasted = string(record(row)?.pasted);
    const pasteId = string(record(row)?.pasteId);
    const again = record(row)?.again === true && { again: true as const };
    return file && typeof since === "number" ? [{ file, since, ...again, pasted, pasteId }] : [];
  });
  const pending = (Array.isArray(value.pending) ? (value.pending as unknown[]) : []).flatMap(
    (row) => {
      const { id, pasted } = record(row) ?? {};
      return typeof id === "string" && typeof pasted === "string" && pasted ? [{ id, pasted }] : [];
    },
  );
  const interrupted = (
    Array.isArray(value.interrupted) ? (value.interrupted as unknown[]) : []
  ).flatMap((row) => {
    const { id, name, kind, size } = record(row) ?? {};
    if (
      typeof id !== "string" ||
      typeof name !== "string" ||
      typeof size !== "number" ||
      (kind !== "file" && kind !== "image" && kind !== "audio")
    )
      return [];
    return [{ id, name, kind, size } as const];
  });
  return {
    ...(Array.isArray(value.interrupted) && { interrupted }),
    pending,
    at: value.at,
    text: value.text,
    command: pickedCommand(value.text, value.command),
    excerpts: excerptsOf(value),
    issue: itemOf(value.issue),
    ...(from &&
      (kind === "issue" || kind === "pullRequest") && {
        from: {
          ...from,
          kind,
          ...(kind === "pullRequest" && source.success && { source: source.data }),
        },
      }),
    ...(base.success && { base: base.data }),
    project: string(value.project),
    ...(replaces && { replaces }),
    ...(restored?.restoration && {
      restored: { ...restored, previous: string(record(value.restored)?.previous) },
    }),
    ...(value.hidden === true && { hidden: true }),
    ...(value.uncertainRemoval === true && { uncertainRemoval: true }),
    files,
  };
}

export function readDraft(place: Place) {
  let raw: string | null;
  try {
    raw = drafts.read(place);
  } catch {
    return { raw: null, saved: null, unavailable: true };
  }
  return { raw, saved: raw === null ? null : parse(raw) };
}

const removedUploads = JSON.stringify({ at: 0, text: "", interrupted: [] });

export const savedPlaces = () => drafts.places(removedUploads);

export function onlyPasteCopiesChanged(previous: string | null, saved: SavedDraft) {
  const before = previous && parse(previous);
  if (!before || before.at !== saved.at) return false;
  const withoutCopies = (draft: SavedDraft) =>
    JSON.stringify(draft, (key, value: unknown) =>
      key === "pending" || key === "evictedPastes" || key === "pasted" ? undefined : value,
    );
  return withoutCopies(before) === withoutCopies(saved);
}

/** Whether the draft holds more than kept messages. */
export function hasMessage(draft: Omit<SavedDraft, "at">) {
  const { text, excerpts, files, pending, interrupted, question, replaces } = draft;
  return !!(
    text ||
    excerpts?.length ||
    files?.length ||
    pending?.length ||
    interrupted?.length ||
    question ||
    replaces ||
    draft.returnedOnArchive
  );
}

/** Whether what stands in the box is the same in both. */
export function onlyKeptChanged(previous: string | null, saved: SavedDraft | null) {
  const inBox = (draft: SavedDraft | null) =>
    draft && hasMessage(draft) ? JSON.stringify({ ...draft, at: 0, kept: undefined }) : "";
  return inBox(previous === null ? null : parse(previous)) === inBox(saved);
}

function pasteFiles(draft: Omit<SavedDraft, "at">) {
  return [draft, ...(draft.kept ?? [])].flatMap(
    (message) => message.files?.filter((row) => row.pasted) ?? [],
  );
}

function evictPending(saved: SavedDraft) {
  const pending = saved.pending?.pop();
  if (!pending) return false;
  (saved.evictedPastes ??= []).push(pending.id);
  return true;
}

function dropPasteCopy(kept: string) {
  for (const key of drafts.keys()) {
    if (key === kept) continue;
    const raw = localStorage.getItem(key);
    if (raw === null) continue;
    const saved = parseStored(raw);
    if (!saved) continue;
    const file = pasteFiles(saved)[0];
    if (file) delete file.pasted;
    else if (!evictPending(saved)) continue;
    const after = JSON.stringify(saved);
    localStorage.setItem(key, after);
    checkedLengths.delete(key);
    return { key, raw, after };
  }
}

function dropOldest(kept: string) {
  const others = drafts
    .keys()
    .filter((key) => key !== kept)
    .flatMap((key) => {
      const raw = localStorage.getItem(key);
      if (raw === null) return [];
      const draft = parseStored(raw);
      return draft?.kept?.length ? [] : [{ key, raw, after: null, at: draft?.at ?? 0 }];
    });
  const oldest = others.reduce<(typeof others)[number] | undefined>(
    (first, row) => (!first || row.at < first.at ? row : first),
    undefined,
  );
  if (oldest) localStorage.removeItem(oldest.key);
  return oldest;
}

function storeWithRoom(key: string, raw: string) {
  const removed: { key: string; raw: string; after: string | null }[] = [];
  try {
    for (;;) {
      try {
        localStorage.setItem(key, raw);
        return;
      } catch (error) {
        if (!(error instanceof DOMException && error.name === "QuotaExceededError")) throw error;
        const change = dropPasteCopy(key) ?? dropOldest(key);
        if (!change) throw error;
        removed.push(change);
      }
    }
  } catch (error) {
    for (const draft of removed.reverse()) {
      try {
        if (localStorage.getItem(draft.key) === draft.after)
          localStorage.setItem(draft.key, draft.raw);
      } catch {
        continue;
      }
    }
    throw error;
  }
}

export function savedExcerpts(words: readonly Excerpt[], files: readonly DraftFile[]) {
  const all = withNotes(words, files);
  const excerpts = all.map((row) =>
    withComment({ ...row, text: hideKeys(row.text) }, hideKeys(commentOf(row) ?? "")),
  );
  const masked = excerpts.some(
    (row, i) => row.text !== all[i]!.text || commentOf(row) !== commentOf(all[i]!),
  );
  return { excerpts, masked };
}

function masked(message: SavedMessage): SavedMessage {
  const text = hideKeys(message.text);
  const { excerpts, masked } = savedExcerpts(
    message.excerpts ?? [],
    message.files?.map((row) => row.file) ?? [],
  );
  const files = message.files?.map((row) => ({
    ...row,
    file: { ...row.file, note: undefined },
    pasted: row.pasted && hideKeys(row.pasted),
  }));
  const pending = message.pending?.map((row) => ({ ...row, pasted: hideKeys(row.pasted) }));
  const hidden =
    pending?.some((row, i) => row.pasted !== message.pending?.[i]?.pasted) ||
    files?.some((row, i) => row.pasted !== message.files?.[i]?.pasted) ||
    text !== message.text ||
    masked;
  const replaces = message.replaces && {
    ...message.replaces,
    text: hideKeys(message.replaces.text),
  };
  return {
    ...message,
    command: pickedCommand(text, message.command),
    files: files?.length ? files : undefined,
    pending: pending?.length ? pending : undefined,
    replaces,
    restored: message.restored && { ...message.restored, text: hideKeys(message.restored.text) },
    text,
    excerpts,
    ...(hidden && { hidden: true }),
  };
}

const checkedLengths = new Map<string, number>();

function needsCheck(key: string, length: number, isNew: boolean) {
  const checked = checkedLengths.get(key);
  return isNew || checked === undefined || length > checked + uncheckedGrowth;
}

function keepWithinLimits(key: string, length: number, isNew: boolean) {
  if (!needsCheck(key, length, isNew)) return;
  while (drafts.keys().length > mostSavedDrafts && dropOldest(key));
  while (savedSize(drafts.keys()) > mostSavedCharacters && (dropPasteCopy(key) || dropOldest(key)));
  checkedLengths.set(key, length);
}

function savedSize(keys: string[], replaced?: string) {
  return keys.reduce(
    (sum, key) => sum + (key === replaced ? 0 : (localStorage.getItem(key)?.length ?? 0)),
    0,
  );
}

/**
 * Saves a draft with every key in it masked, or removes it for `null`, and gives what is now
 * stored in `raw` (undefined on failure). Only ordinary drafts are evicted.
 */
export function writeDraft(
  place: Place,
  draft: Omit<SavedDraft, "at"> | null,
  mode?: { before: string; after: string | null } | "retry",
  before?: SavedDraft | null,
) {
  const key = drafts.keyOf(place);
  try {
    if (!draft) {
      const raw = before?.interrupted ? removedUploads : null;
      drafts.write(place, raw);
      checkedLengths.delete(key);
      return { raw, omitted: false };
    }
    const previous = localStorage.getItem(key);
    if (mode && mode !== "retry" && previous === mode.after) {
      localStorage.setItem(key, mode.before);
      return { raw: mode.before, omitted: false };
    }
    const now = Date.now();
    const saved: SavedDraft = {
      ...masked({ ...draft, at: now === before?.at ? now + 1 : now }),
      interrupted: draft.interrupted ?? (before?.interrupted && []),
      evictedPastes: before?.evictedPastes?.filter(
        (id) =>
          !draft.pending?.some((row) => row.id === id) &&
          !draft.files?.some((row) => row.pasteId === id),
      ),
      kept: draft.kept?.map(masked),
    };
    let raw = JSON.stringify(saved);
    if (mode === "retry") {
      const others = drafts.keys().filter((other) => other !== key);
      if (others.length >= mostSavedDrafts || raw.length + savedSize(others) > mostSavedCharacters)
        return { raw: undefined, omitted: false };
      localStorage.setItem(key, raw);
      checkedLengths.set(key, raw.length);
      return { raw, omitted: false };
    }
    if (previous && previous.length > mostSavedCharacters && raw.length <= previous.length) {
      localStorage.setItem(key, raw);
      return { raw, omitted: false };
    }
    const isNew = previous === null;
    const pastes = pasteFiles(saved);
    let omitted = false;
    if (
      (pastes.length || saved.pending?.length) &&
      (raw.length > mostSavedCharacters || needsCheck(key, raw.length, isNew))
    ) {
      const available = mostSavedCharacters - savedSize(drafts.keys(), key);
      for (const row of pastes.sort((a, b) => b.pasted!.length - a.pasted!.length)) {
        if (raw.length <= available) break;
        row.pasted = undefined;
        omitted = true;
        raw = JSON.stringify(saved);
      }
      while (saved.pending?.length && raw.length > available) {
        evictPending(saved);
        omitted = true;
        raw = JSON.stringify(saved);
      }
    }
    if (raw.length > mostSavedCharacters) return { raw: undefined, omitted };
    if (pastes.length || saved.pending?.length) {
      try {
        localStorage.setItem(key, raw);
      } catch {
        while (evictPending(saved));
        saved.pending = undefined;
        omitted = true;
        for (const row of pastes) row.pasted = undefined;
        raw = JSON.stringify(saved);
        localStorage.setItem(key, raw);
      }
    } else storeWithRoom(key, raw);
    keepWithinLimits(key, raw.length, isNew);
    return { raw, omitted };
  } catch {
    return {
      raw: undefined,
      omitted: !!draft?.pending?.length || (!!draft && pasteFiles(draft).length > 0),
    };
  }
}

/** Calls `listener` when another window of the app saved or removed a draft. */
export const watchDrafts = drafts.watch;
