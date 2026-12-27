import { hideKeys } from "@whaleshark/protocol";
import type { Delivery } from "../sessions";
import {
  draftFileOf,
  restoreNotes,
  savedExcerpts,
  type DraftFile,
  excerptsOf,
  placeStore,
  replacedOf,
  type Place,
  type SavedDraft,
} from "./draft-store";
import { pickedCommand, withExcerpts, withNotes, type Excerpt } from "./excerpts";

export interface UnsentMessage {
  command?: string;
  /** Made on this device. The server takes a message with the same key once. */
  key: string;
  originalKey?: string;
  /** When the person sent it, in milliseconds since the epoch. */
  at: number;
  text: string;
  excerpts: readonly Excerpt[];
  files: readonly (DraftFile & { pasted?: string })[];
  delivery: Delivery;
  /**
   * `waiting` never left this device, `tried` may have reached the server, and `unsure` did not
   * show up there after it was tried.
   */
  state: "waiting" | "tried" | "unsure";
  attempt?: "keyed" | { seq: number; queue: readonly string[]; displayOnly?: boolean };
  project?: string;
  agent?: string;
  /** Whether it was written for a session that was archived then. */
  archived?: true;
  returnToNew?: true;
  /** Whether a key in it was masked, so that it is no longer what the person wrote. */
  hidden?: true;
  replaces?: SavedDraft["replaces"];
  replaceThrough?: number;
  /** The ids of those of its files that an earlier message had. */
  again?: readonly string[];
}

const store = placeStore("whaleshark.unsent.");
const deliveries: readonly unknown[] = ["start", "steer", "queue"] satisfies Delivery[];
const states: readonly unknown[] = [
  "waiting",
  "tried",
  "unsure",
] satisfies UnsentMessage["state"][];

/** The message as the agent gets it. */
export const fullText = ({
  command,
  excerpts,
  text,
  files,
}: Pick<UnsentMessage, "command" | "excerpts" | "text" | "files">) =>
  withExcerpts(withNotes(excerpts, files), text, command);

function attemptOf(value: unknown): UnsentMessage["attempt"] {
  if (value === "keyed") return value;
  if (!value || typeof value !== "object") return undefined;
  const { seq, queue } = value as Record<string, unknown>;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return undefined;
  if (!Array.isArray(queue) || !queue.every((id) => typeof id === "string")) return undefined;
  return { seq, queue };
}

function messageOf(value: unknown): UnsentMessage[] {
  if (typeof value !== "object" || value === null) return [];
  const row = value as Record<string, unknown>;
  if (
    typeof row.key !== "string" ||
    typeof row.at !== "number" ||
    typeof row.text !== "string" ||
    !deliveries.includes(row.delivery) ||
    !states.includes(row.state)
  )
    return [];
  const files = (Array.isArray(row.files) ? (row.files as unknown[]) : []).flatMap((file) => {
    const parsed = draftFileOf(file);
    if (!parsed) return [];
    const pasted = (file as Record<string, unknown>).pasted;
    return [typeof pasted === "string" ? { ...parsed, pasted } : parsed];
  });
  const replaces = replacedOf(row.replaces);
  const again = Array.isArray(row.again)
    ? row.again.filter((id): id is string => typeof id === "string")
    : undefined;
  return [
    {
      key: row.key,
      ...(typeof row.originalKey === "string" && { originalKey: row.originalKey }),
      at: row.at,
      text: row.text,
      command: pickedCommand(row.text, row.command),
      excerpts: restoreNotes(excerptsOf(row), files),
      files,
      delivery: row.delivery as Delivery,
      state: row.state as UnsentMessage["state"],
      attempt: attemptOf(row.attempt),
      ...(typeof row.project === "string" && { project: row.project }),
      ...(typeof row.agent === "string" && { agent: row.agent }),
      ...(row.state === "unsure" && row.returnToNew === true && { returnToNew: true }),
      ...(row.archived === true && { archived: true }),
      ...(row.hidden === true && { hidden: true }),
      ...(replaces && { replaces }),
      ...(typeof row.replaceThrough === "number" &&
        Number.isSafeInteger(row.replaceThrough) &&
        row.replaceThrough >= 0 && { replaceThrough: row.replaceThrough }),
      ...(again && { again }),
    },
  ];
}

function masked(message: UnsentMessage): UnsentMessage {
  const text = hideKeys(message.text);
  const { excerpts, masked } = savedExcerpts(message.excerpts, message.files);
  const files = message.files.map((file) => ({
    ...file,
    note: undefined,
    pasted: file.pasted && hideKeys(file.pasted),
  }));
  const hidden =
    masked ||
    text !== message.text ||
    files.some((file, i) => file.pasted !== message.files[i]?.pasted);
  const replaces = message.replaces && {
    ...message.replaces,
    text: hideKeys(message.replaces.text),
  };
  const attempt = message.attempt;
  return {
    ...message,
    command: pickedCommand(text, message.command),
    text,
    excerpts,
    files,
    replaces,
    ...(attempt !== "keyed" && attempt?.displayOnly && { attempt: undefined }),
    ...(hidden && { hidden }),
  };
}

export function readUnsent(place: Place): { raw: string | null; messages: UnsentMessage[] } {
  try {
    const raw = store.read(place);
    const rows: unknown = raw === null ? [] : JSON.parse(raw);
    return { raw, messages: Array.isArray(rows) ? rows.flatMap(messageOf) : [] };
  } catch {
    return { raw: null, messages: [] };
  }
}

/** Keeps the messages with every key in them masked, and reports whether storage accepted them. */
export function writeUnsent(place: Place, messages: readonly UnsentMessage[]) {
  const rows = messages.map(masked);
  const save = (raw: string | null) => {
    try {
      store.write(place, raw);
      return { saved: true, raw };
    } catch {
      return { saved: false, raw: readUnsent(place).raw };
    }
  };
  const result = save(rows.length ? JSON.stringify(rows) : null);
  if (result.saved || !rows.some((row) => row.files.some((file) => file.pasted))) return result;
  return save(
    JSON.stringify(rows, (name, value: unknown) => (name === "pasted" ? undefined : value)),
  );
}

export const unsentPlaces = store.places;
export const watchUnsent = store.watch;
