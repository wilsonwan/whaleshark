import { attachmentSchema, hideKeys, type Attachment } from "@whaleshark/protocol";
import type { Delivery } from "../sessions";
import { excerptsOf, placeStore, replacedOf, type Place, type SavedDraft } from "./draft-store";
import { withExcerpts, type Excerpt } from "./excerpts";

export interface UnsentMessage {
  /** Made on this device. The server takes a message with the same key once. */
  key: string;
  /** When the person sent it, in milliseconds since the epoch. */
  at: number;
  text: string;
  excerpts: readonly Excerpt[];
  files: readonly Attachment[];
  delivery: Delivery;
  /**
   * `waiting` never left this device, `tried` may have reached the server, and `unsure` did not
   * show up there after it was tried.
   */
  state: "waiting" | "tried" | "unsure";
  project?: string;
  /** Whether it was written for a session that was archived then. */
  archived?: true;
  /** Whether a key in it was masked, so that it is no longer what the person wrote. */
  hidden?: true;
  replaces?: SavedDraft["replaces"];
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
export const fullText = ({ excerpts, text }: Pick<UnsentMessage, "excerpts" | "text">) =>
  withExcerpts(excerpts, text);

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
    const parsed = attachmentSchema.safeParse(file);
    return parsed.success ? [parsed.data] : [];
  });
  const replaces = replacedOf(row.replaces);
  const again = Array.isArray(row.again)
    ? row.again.filter((id): id is string => typeof id === "string")
    : undefined;
  return [
    {
      key: row.key,
      at: row.at,
      text: row.text,
      excerpts: excerptsOf(row),
      files,
      delivery: row.delivery as Delivery,
      state: row.state as UnsentMessage["state"],
      ...(typeof row.project === "string" && { project: row.project }),
      ...(row.archived === true && { archived: true }),
      ...(row.hidden === true && { hidden: true }),
      ...(replaces && { replaces }),
      ...(again && { again }),
    },
  ];
}

function masked(message: UnsentMessage): UnsentMessage {
  const text = hideKeys(message.text);
  const excerpts = message.excerpts.map((row) => ({ ...row, text: hideKeys(row.text) }));
  const hidden =
    text !== message.text || excerpts.some((row, i) => row.text !== message.excerpts[i]!.text);
  const replaces = message.replaces && {
    ...message.replaces,
    text: hideKeys(message.replaces.text),
  };
  return { ...message, text, excerpts, replaces, ...(hidden && { hidden }) };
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

/** Keeps the messages with every key in them masked, and gives what is now stored. */
export function writeUnsent(place: Place, messages: readonly UnsentMessage[]) {
  const raw = messages.length ? JSON.stringify(messages.map(masked)) : null;
  try {
    store.write(place, raw);
    return raw;
  } catch {
    return readUnsent(place).raw;
  }
}

export const unsentPlaces = store.places;
export const watchUnsent = store.watch;
