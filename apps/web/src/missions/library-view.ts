import { mediaTypeFor, type MissionLibraryEntry } from "@whaleshark/protocol";

export type FileKind = "pictures" | "documents" | "pages" | "media" | "other";
export type ShownKind = "all" | FileKind;
export type FileSort = "name" | "added";

export const fileKinds: readonly { value: ShownKind; label: string }[] = [
  { value: "all", label: "All" },
  { value: "pictures", label: "Pictures" },
  { value: "documents", label: "Documents" },
  { value: "pages", label: "Web pages" },
  { value: "media", label: "Sound and film" },
  { value: "other", label: "Other" },
];

/** What tells of which kind a file is. */
export type KindFacts = Pick<MissionLibraryEntry, "kind" | "path" | "mediaType">;

export interface LibraryAsked {
  /** The path of the open folder, empty for all files. */
  folder: string;
  search: string;
  kind: ShownKind;
  sort: FileSort;
}

export interface LibraryRow {
  entry: MissionLibraryEntry;
  /** How many files are in a folder and in the folders in it. 0 for a file. */
  files: number;
}

export interface LibraryView {
  /** The folder that is shown: the one asked for, or the nearest above it that is there. */
  folder: string;
  /** Whether the rows come from every folder below the open one. */
  isFlat: boolean;
  /** Empty in a folder and in a flat list. */
  pinned: readonly LibraryRow[];
  rows: readonly LibraryRow[];
  /** How many files of each kind there are in the open folder and below it, before the search. */
  counts: Readonly<Record<ShownKind, number>>;
}

export const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
/** The path of the folder that something is in, empty at the top. */
export const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const isBelow = (path: string, folder: string) =>
  folder === "" || path.startsWith(`${folder}/`);
export const isKnown = ({ kind }: MissionLibraryEntry) => kind === "file" || kind === "folder";

const kindsByEnding = new Map<string, FileKind>(
  Object.entries({
    pictures: "png jpg jpeg gif webp svg avif bmp heic heif ico tif tiff",
    pages: "html htm xhtml",
    documents:
      "txt md markdown csv tsv json pdf rtf doc docx odt pages xls xlsx ods numbers ppt pptx odp key epub",
  }).flatMap(([kind, endings]) =>
    endings.split(" ").map((ending) => [ending, kind as FileKind] as const),
  ),
);

function kindOfType(type: string): FileKind | undefined {
  if (type.startsWith("image/")) return "pictures";
  if (type === "text/html") return "pages";
  if (/^(?:audio|video)\//.test(type)) return "media";
  if (type.startsWith("text/") || type === "application/json" || type === "application/pdf")
    return "documents";
  return undefined;
}

/** The kind of a file, from its media type, and only then from the ending of its name. */
export function kindOf({ mediaType, path }: Pick<KindFacts, "mediaType" | "path">): FileKind {
  const ending = /\.([^.]+)$/.exec(nameOf(path))?.[1]?.toLowerCase() ?? "";
  return (
    kindOfType(mediaType ?? "") ??
    kindsByEnding.get(ending) ??
    kindOfType(mediaTypeFor(path) ?? "") ??
    "other"
  );
}

const compareNames = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
const compareExactly = (a: string, b: string) => (a === b ? 0 : a < b ? -1 : 1);

const byName = ({ entry: a }: LibraryRow, { entry: b }: LibraryRow) =>
  compareNames(nameOf(a.path), nameOf(b.path)) ||
  compareExactly(a.path, b.path) ||
  compareExactly(a.id, b.id);

const isFolder = ({ entry }: LibraryRow) => entry.kind === "folder";

const orderOf = (sort: FileSort) => (a: LibraryRow, b: LibraryRow) => {
  if (isFolder(a) !== isFolder(b)) return isFolder(a) ? -1 : 1;
  const isByName = sort === "name" || isFolder(a);
  return (isByName ? 0 : b.entry.createdAt - a.entry.createdAt) || byName(a, b);
};

const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

/** The nearest folder that is there, from the one asked for upwards. */
function nearest(folder: string, entries: readonly MissionLibraryEntry[]) {
  const folders = new Set(entries.filter(({ kind }) => kind === "folder").map(({ path }) => path));
  let found = folder;
  while (found && !folders.has(found)) found = folderOf(found);
  return found;
}

function countFiles(entries: readonly MissionLibraryEntry[]): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const { kind, path } of entries)
    if (kind === "file")
      for (let folder = folderOf(path); folder; folder = folderOf(folder))
        counts.set(folder, (counts.get(folder) ?? 0) + 1);
  return counts;
}

/** What the list of files shows. */
export function libraryView(
  all: readonly MissionLibraryEntry[],
  { folder: asked, search, kind, sort }: LibraryAsked,
): LibraryView {
  const entries = all.filter(isKnown);
  const folder = nearest(asked, entries);
  const files = countFiles(entries);
  const rowOf = (entry: MissionLibraryEntry): LibraryRow => ({
    entry,
    files: entry.kind === "folder" ? (files.get(entry.path) ?? 0) : 0,
  });
  const order = orderOf(sort);
  const below = entries.filter(({ path }) => isBelow(path, folder));

  const counts = { all: 0, pictures: 0, documents: 0, pages: 0, media: 0, other: 0 };
  for (const entry of below)
    if (entry.kind === "file") {
      counts.all++;
      counts[kindOf(entry)]++;
    }

  const words = plain(search).split(/\s+/).filter(Boolean);
  const isFlat = words.length > 0 || kind !== "all";
  const isWanted = (entry: MissionLibraryEntry) => {
    if (kind !== "all" && (entry.kind === "folder" || kindOf(entry) !== kind)) return false;
    const path = words.length ? plain(entry.path) : "";
    return words.every((word) => path.includes(word));
  };
  return {
    folder,
    isFlat,
    pinned:
      isFlat || folder !== ""
        ? []
        : entries
            .filter(({ pinned }) => pinned)
            .map(rowOf)
            .sort(order),
    rows: below
      .filter((entry) => (isFlat ? isWanted(entry) : folderOf(entry.path) === folder))
      .map(rowOf)
      .sort(order),
    counts,
  };
}
