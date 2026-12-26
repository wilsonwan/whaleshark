import {
  attachmentSchema,
  hideKeys,
  worktreeBaseSchema,
  type Attachment,
  type WorktreeBase,
} from "@whaleshark/protocol";
import { isExcerptKind, type Excerpt } from "./excerpts";

export interface Place {
  machine: string;
  session: string;
}

export interface StartedFrom {
  project: string;
  kind: "issue" | "pullRequest";
  number: number;
}

export type DraftFile = Attachment & { restoredBy?: string };

export interface SavedDraft extends SavedMessage {
  kept?: readonly SavedMessage[];
}

export interface SavedMessage {
  /** When it was saved, in milliseconds since the epoch. */
  at: number;
  text: string;
  excerpts?: readonly Excerpt[];
  issue?: { project: string; number: number };
  from?: StartedFrom;
  base?: WorktreeBase;
  project?: string;
  replaces?: { item: string; text: string; restoration?: string };
  /** Whether a key in it was masked. */
  hidden?: true;
  /**
   * `since` is when the server had the file, in milliseconds since the epoch. A file of a message
   * that was sent, which `again` tells, does not go away.
   */
  files?: { file: DraftFile; since: number; again?: true }[];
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
    places: (): Place[] => {
      try {
        return keys().flatMap((key) => placeIn(prefix, key) ?? []);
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
    const { kind, source, text } = record(row) ?? {};
    return typeof source === "string" && typeof text === "string"
      ? [{ kind: isExcerptKind(kind) ? kind : "quote", source, text }]
      : [];
  });
}

export function draftFileOf(value: unknown): DraftFile | undefined {
  const file = attachmentSchema.safeParse(value);
  if (!file.success) return;
  const restoredBy = string(record(value)?.restoredBy);
  return restoredBy ? { ...file.data, restoredBy } : file.data;
}

export function replacedOf(value: unknown): SavedDraft["replaces"] {
  const { item, text, restoration } = record(value) ?? {};
  if (typeof item !== "string" || typeof text !== "string") return;
  return { item, text, restoration: string(restoration) };
}

function parse(raw: string): SavedDraft | null {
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
  return { ...draft, kept };
}

function messageOf(value: Record<string, unknown> | undefined): SavedMessage | null {
  if (typeof value?.text !== "string" || typeof value.at !== "number") return null;
  const from = itemOf(value.from);
  const kind = record(value.from)?.kind;
  const base = worktreeBaseSchema.safeParse(value.base);
  const replaces = replacedOf(value.replaces);
  const files = (Array.isArray(value.files) ? (value.files as unknown[]) : []).flatMap((row) => {
    const file = draftFileOf(record(row)?.file);
    const since = record(row)?.since;
    const again = record(row)?.again === true && { again: true as const };
    return file && typeof since === "number" ? [{ file, since, ...again }] : [];
  });
  return {
    at: value.at,
    text: value.text,
    excerpts: excerptsOf(value),
    issue: itemOf(value.issue),
    ...(from && (kind === "issue" || kind === "pullRequest") && { from: { ...from, kind } }),
    ...(base.success && { base: base.data }),
    project: string(value.project),
    ...(replaces && { replaces }),
    ...(value.hidden === true && { hidden: true }),
    files,
  };
}

export function readDraft(place: Place): { raw: string | null; saved: SavedDraft | null } {
  let raw: string | null;
  try {
    raw = drafts.read(place);
  } catch {
    raw = null;
  }
  return { raw, saved: raw === null ? null : parse(raw) };
}

export const savedPlaces = drafts.places;

function dropOldest(kept: string) {
  const others = drafts
    .keys()
    .filter((key) => key !== kept)
    .flatMap((key) => {
      const draft = parse(localStorage.getItem(key) ?? "");
      return draft?.kept?.length ? [] : [{ key, at: draft?.at ?? 0 }];
    });
  const oldest = others.reduce<(typeof others)[number] | undefined>(
    (first, row) => (!first || row.at < first.at ? row : first),
    undefined,
  );
  if (oldest) localStorage.removeItem(oldest.key);
  return !!oldest;
}

function masked(message: SavedMessage): SavedMessage {
  const text = hideKeys(message.text);
  const excerpts = message.excerpts?.map((row) => ({ ...row, text: hideKeys(row.text) }));
  const hidden =
    text !== message.text || excerpts?.some((row, i) => row.text !== message.excerpts?.[i]?.text);
  const replaces = message.replaces && {
    ...message.replaces,
    text: hideKeys(message.replaces.text),
  };
  return { ...message, replaces, text, excerpts, ...(hidden && { hidden: true }) };
}

const checkedLengths = new Map<string, number>();

function keepWithinLimits(key: string, length: number, isNew: boolean) {
  const checked = checkedLengths.get(key);
  if (!isNew && checked !== undefined && length <= checked + uncheckedGrowth) return;
  while (overLimit() && dropOldest(key));
  checkedLengths.set(key, length);
}

function overLimit() {
  const keys = drafts.keys();
  const size = keys.reduce((sum, key) => sum + (localStorage.getItem(key)?.length ?? 0), 0);
  return keys.length > mostSavedDrafts || size > mostSavedCharacters;
}

/**
 * Saves a draft with every key in it masked, or removes it for `null`, and gives what is now
 * stored, or undefined on failure. Only ordinary drafts make room when there is too much.
 */
export function writeDraft(place: Place, draft: Omit<SavedDraft, "at"> | null) {
  const key = drafts.keyOf(place);
  try {
    if (!draft) {
      drafts.write(place, null);
      checkedLengths.delete(key);
      return null;
    }
    const raw = JSON.stringify({
      ...masked({ ...draft, at: Date.now() }),
      kept: draft.kept?.map(masked),
    });
    const isNew = localStorage.getItem(key) === null;
    for (;;) {
      try {
        localStorage.setItem(key, raw);
        break;
      } catch (error) {
        if (!dropOldest(key)) throw error;
      }
    }
    keepWithinLimits(key, raw.length, isNew);
    return raw;
  } catch {
    return undefined;
  }
}

/** Calls `listener` when another window of the app saved or removed a draft. */
export const watchDrafts = drafts.watch;
