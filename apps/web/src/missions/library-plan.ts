import {
  missionLibraryPathSchema,
  missionLimits,
  type MissionLibraryEntry,
} from "@whaleshark/protocol";
import type { ChosenFile, NotAdded } from "./chosen-files";
import type { Library } from "./library-store";
import { folderOf } from "./library-view";
import { amount, fileCount } from "./library-words";

export interface PlannedFile extends ChosenFile {
  /** Whether a file with its path is there. */
  isTaken: boolean;
}

export interface Plan {
  files: readonly PlannedFile[];
  notAdded: readonly NotAdded[];
  /** Why nothing of it can be added. Empty when it fits. */
  refusal: string;
}

export function* foldersAbove(path: string) {
  for (let folder = folderOf(path); folder; folder = folderOf(folder)) yield folder;
}

function badPath(path: string) {
  return path.split("/").length > missionLimits.libraryDepth
    ? "It is too many folders deep."
    : "Its name or path is too long, or has characters that a project cannot keep.";
}

/** What a project has, or a form that makes one. */
export interface Held extends Pick<Library, "bytes" | "limits"> {
  entries: readonly Pick<MissionLibraryEntry, "kind" | "path" | "size">[];
}

const folderCount = (count: number) => (count === 1 ? "1 folder" : `${count} folders`);

/** Compares what was chosen for a folder with what the project has. */
export function planAdding(list: Held, folder: string, chosen: readonly ChosenFile[]): Plan {
  const known = new Map(list.entries.map((entry) => [entry.path, entry]));
  const files: PlannedFile[] = [];
  const notAdded: NotAdded[] = [];
  const seen = new Set<string>();
  const folders = new Set<string>();
  for (const one of chosen) {
    const path = (folder ? `${folder}/${one.path}` : one.path).normalize("NFC");
    const parents = [...foldersAbove(path)];
    const inTheWay = parents.find((above) => seen.has(above) || known.get(above)?.kind === "file");
    const reason = !missionLibraryPathSchema.safeParse(path).success
      ? badPath(path)
      : one.file.size > list.limits.fileBytes
        ? `One file can have at most ${amount(list.limits.fileBytes)}.`
        : folders.has(path) || known.get(path)?.kind === "folder"
          ? "A folder has this name."
          : inTheWay !== undefined
            ? `A file has the name of the folder “${inTheWay}”.`
            : seen.has(path)
              ? "It was chosen twice."
              : "";
    if (reason) notAdded.push({ path, reason });
    else {
      seen.add(path);
      for (const parent of parents) folders.add(parent);
      files.push({ ...one, path, isTaken: known.has(path) });
    }
  }
  return { files, notAdded, refusal: refusalOf(list, known, files) };
}

function refusalOf(
  { entries, bytes, limits }: Held,
  known: ReadonlyMap<string, Held["entries"][number]>,
  files: readonly PlannedFile[],
): string {
  const sum = (sizes: readonly number[]) => sizes.reduce((all, size) => all + size, 0);
  const added = files.filter(({ isTaken }) => !isTaken).length;
  const newFolders = new Set(files.flatMap(({ path }) => [...foldersAbove(path)])).values();
  const folders = [...newFolders].filter((folder) => !known.has(folder)).length;
  const hasFiles = entries.filter(({ kind }) => kind === "file").length;
  const hasFolders = entries.filter(({ kind }) => kind === "folder").length;
  const freed = sum(files.map(({ path }) => known.get(path)?.size ?? 0));
  const chosen = sum(files.map(({ file }) => file.size));
  const isOver = (more: number, has: number, limit: number) => more > 0 && has + more > limit;
  if (isOver(added, hasFiles, limits.files))
    return `A project holds at most ${fileCount(limits.files)}. There is room for ${Math.max(0, limits.files - hasFiles)} more, and you chose ${added} new ones.`;
  if (isOver(folders, hasFolders, limits.folders))
    return `A project holds at most ${folderCount(limits.folders)}. There is room for ${Math.max(0, limits.folders - hasFolders)} more, and you chose ${folders} new ones.`;
  if (isOver(chosen - freed, bytes, limits.bytes))
    return `The files of a project take at most ${amount(limits.bytes)} together. There is room for ${amount(Math.max(0, limits.bytes - bytes + freed))}, and you chose ${amount(chosen, "up")}.`;
  return "";
}
