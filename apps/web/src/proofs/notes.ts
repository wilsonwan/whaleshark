import type { ProofPicture } from "@whaleshark/protocol";

/** What a person wants to be different at one place of a proof. */
export interface ProofNote {
  /** From 0 to 1 along each side of the picture. */
  x: number;
  y: number;
  text: string;
  /** In a video, the moment in milliseconds. */
  at?: number;
  /** In a comparison, which of its pictures. */
  picture?: Exclude<ProofPicture, "picture">;
  /** In a prototype, the element that was pressed, such as `the button “Connect”`. */
  element?: string;
}

/** A note as a message tells it. */
export interface SentNote {
  /** Such as `at 0:11`. Empty when only the place in the picture tells it. */
  place: string;
  text: string;
}

export interface SentNotes {
  title: string;
  notes: SentNote[];
}

const picturesLine = "Each has a picture with its mark on it, in the same order.";
const headLine = /^Notes on “(.+)”$/;
const noteLine = /^(\d+)\. \((?:(.+), )?\d+% from the left and \d+% from the top\)$/;

export function momentText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const percent = (share: number) => `${Math.round(share * 100)}%`;

export function placeText({ at, picture, element }: ProofNote): string {
  if (at !== undefined) return `at ${momentText(at)}`;
  if (picture) return `in the picture ${picture}`;
  return element ? `on ${element}` : "";
}

/** The one message that the agent gets for all notes. `notesIn` reads it again. */
export function notesMessage(
  title: string,
  notes: readonly ProofNote[],
  hasPictures: boolean,
): string {
  const written = notes.map((note, index) => {
    const within = `${percent(note.x)} from the left and ${percent(note.y)} from the top`;
    const place = [placeText(note), within].filter(Boolean).join(", ");
    return `${index + 1}. (${place})\n${note.text}`;
  });
  return [`Notes on “${title}”`, ...(hasPictures ? [picturesLine] : []), ...written].join("\n\n");
}

/** The notes of a message that `notesMessage` made, or null for any other message. */
export function notesIn(message: string): SentNotes | null {
  const [head = "", ...lines] = message.split("\n");
  const title = headLine.exec(head)?.[1];
  if (title === undefined) return null;
  const notes: SentNote[] = [];
  for (const line of lines) {
    const found = noteLine.exec(line);
    if (found && Number(found[1]) === notes.length + 1)
      notes.push({ place: found[2] ?? "", text: "" });
    else if (notes.length) notes.at(-1)!.text += `${line}\n`;
    else if (line && line !== picturesLine) return null;
  }
  if (!notes.length) return null;
  return { title, notes: notes.map(({ place, text }) => ({ place, text: text.trim() })) };
}

export const takenMessage = (title: string) => `I looked at “${title}” and take it as it is.`;

export const countOfNotes = (count: number) => (count === 1 ? "1 note" : `${count} notes`);
