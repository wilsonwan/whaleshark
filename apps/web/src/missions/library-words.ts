import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { kindOf, type KindFacts, nameOf } from "./library-view";

const units = ["KiB", "MiB", "GiB"] as const;

/** An amount in the unit that suits it. It is cut, or raised for one that must not look smaller. */
export function amount(bytes: number, to: "down" | "up" = "down"): string {
  if (bytes < 1024) return bytes === 1 ? "1 byte" : `${bytes} bytes`;
  let size = bytes / 1024;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  const step = size < 100 ? 10 : 1;
  const even = to === "up" ? Math.ceil(size * step) : Math.floor(size * step);
  return `${even / step} ${units[unit]}`;
}

export const fileCount = (count: number) => (count === 1 ? "1 file" : `${count} files`);

const kindNames = {
  pictures: "Picture",
  pages: "Web page",
  documents: "Document",
  other: "File",
} as const;

/** What a file is, in one or two words, such as "PDF". */
export function kindName(entry: KindFacts): string {
  if (entry.kind === "folder") return "Folder";
  const kind = kindOf(entry);
  if (entry.mediaType === "application/pdf") return "PDF";
  if (kind === "media") return entry.mediaType?.startsWith("video/") ? "Film" : "Sound";
  if (kind === "documents" && entry.mediaType?.startsWith("text/")) return "Text";
  const ending = /\.([A-Za-z0-9]{1,5})$/.exec(nameOf(entry.path))?.[1];
  if (ending && (kind === "documents" || kind === "other")) return `${ending.toUpperCase()} file`;
  return kindNames[kind];
}

/** Who added an entry. Undefined for the person. An unknown `origin` counts as an agent. */
export function makerOf(
  { origin, thread, session }: MissionLibraryEntry,
  coordinator: string | null,
): string | undefined {
  if (thread) return thread.title;
  if (origin === "person") return undefined;
  return session !== null && session === coordinator ? "Coordinator" : "An earlier thread";
}
