import { callable } from "../desktop/callable";

/** Why there are no notes to show. A development build was never released. */
export type NotesFailure = "development" | "offline" | "missing" | "unreadable";
export type ReleaseNotes = { notes: string } | { failure: NotesFailure };

export interface DesktopReleaseNotes {
  /** Asks GitHub for the notes of the running version. Never rejects. */
  read(): Promise<ReleaseNotes>;
}

const failures: readonly unknown[] = [
  "development",
  "offline",
  "missing",
  "unreadable",
] satisfies NotesFailure[];
const longestNotes = 256 * 1024;

function readReply(value: unknown): ReleaseNotes {
  if (typeof value === "object" && value !== null) {
    if ("notes" in value && typeof value.notes === "string" && value.notes.length <= longestNotes)
      return { notes: value.notes };
    if ("failure" in value && failures.includes(value.failure))
      return { failure: value.failure as NotesFailure };
  }
  return { failure: "unreadable" };
}

export function readReleaseNotes(value: unknown): DesktopReleaseNotes | undefined {
  if (typeof value !== "object" || value === null || !("read" in value) || !callable(value.read))
    return;
  const { read } = value;
  return {
    read: async () => {
      try {
        return readReply(await read());
      } catch {
        return { failure: "unreadable" };
      }
    },
  };
}
