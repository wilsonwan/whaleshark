import { isLeftOutOfLibrary } from "@whaleshark/protocol";

export interface ChosenFile {
  /** Below the open folder. A file of a chosen folder begins with the name of that. */
  path: string;
  file: File;
  isFromFolder: boolean;
}

export interface NotAdded {
  path: string;
  reason: string;
}

export interface Chosen {
  files: readonly ChosenFile[];
  /** How many hidden files, and folders that are hidden or hold packages, were left out. */
  leftOut: number;
  /** The names of the chosen folders, each with what was left out of it. */
  folders: ReadonlyMap<string, number>;
  notAdded: readonly NotAdded[];
}

/** The first name on the way to a file that is left out, with what stands before it. */
function leftOutAt(path: string): string | undefined {
  const names = path.split("/");
  return names
    .map((_, index) => names.slice(0, index + 1).join("/"))
    .find((start) => isLeftOutOfLibrary(start));
}

const filesPerBatch = 100;

/** Keep the file list intact until the returned call finishes reading it. */
export function fromDialog(list: Iterable<File>) {
  return (signal: AbortSignal) => readDialog(list, signal);
}

async function readDialog(list: Iterable<File>, signal: AbortSignal): Promise<Chosen> {
  const files: ChosenFile[] = [];
  const leftOut = new Set<string>();
  const folders = new Map<string, number>();
  let read = 0;
  for (const file of list) {
    if (read > 0 && read % filesPerBatch === 0)
      await new Promise<void>((done) => setTimeout(done, 0));
    if (signal.aborted) break;
    read++;
    const relative = file.webkitRelativePath;
    const isFromFolder = !!relative;
    const path = relative || file.name;
    const hidden = isFromFolder ? leftOutAt(path) : undefined;
    const isNew = hidden !== undefined && !leftOut.has(hidden);
    if (hidden === undefined) files.push({ path, file, isFromFolder });
    else leftOut.add(hidden);
    if (!isFromFolder) continue;
    const [folder = ""] = path.split("/");
    folders.set(folder, (folders.get(folder) ?? 0) + Number(isNew));
  }
  return { files, leftOut: leftOut.size, folders, notAdded: [] };
}

async function childrenOf(folder: FileSystemDirectoryEntry, signal: AbortSignal) {
  const reader = folder.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!some.length || signal.aborted) return all;
    all.push(...some);
  }
}

const fileOf = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function readFolder(
  top: FileSystemDirectoryEntry,
  signal: AbortSignal,
  files: ChosenFile[],
  notAdded: NotAdded[],
) {
  let leftOut = 0;
  const waiting: { entry: FileSystemEntry; path: string }[] = [{ entry: top, path: top.name }];
  for (let next = waiting.pop(); next && !signal.aborted; next = waiting.pop()) {
    const { entry, path } = next;
    if (isLeftOutOfLibrary(path)) {
      leftOut++;
      continue;
    }
    try {
      if (entry.isDirectory) {
        const children = await childrenOf(entry as FileSystemDirectoryEntry, signal);
        if (signal.aborted) break;
        for (const child of children.reverse())
          waiting.push({ entry: child, path: `${path}/${child.name}` });
      } else
        files.push({ path, file: await fileOf(entry as FileSystemFileEntry), isFromFolder: true });
    } catch {
      notAdded.push({ path, reason: "It could not be read." });
    }
  }
  return leftOut;
}

/**
 * What was dropped. It must be called while the drop is handled, because the browser forgets it
 * afterwards. The returned call goes through the folders.
 */
export function fromDrop({ items, files }: DataTransfer): (signal: AbortSignal) => Promise<Chosen> {
  const entries: (File | FileSystemDirectoryEntry)[] = [];
  const dropped = [...items].filter(({ kind }) => kind === "file");
  for (const item of dropped) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      entries.push(entry as FileSystemDirectoryEntry);
      continue;
    }
    const file = item.getAsFile();
    if (file) entries.push(file);
  }
  if (!dropped.length) entries.push(...files);
  return async (signal) => {
    const chosen: ChosenFile[] = [];
    const folders = new Map<string, number>();
    const notAdded: NotAdded[] = [];
    let leftOut = 0;
    for (const entry of entries) {
      if (signal.aborted) break;
      if ("isDirectory" in entry) {
        const skipped = await readFolder(entry, signal, chosen, notAdded);
        folders.set(entry.name, (folders.get(entry.name) ?? 0) + skipped);
        leftOut += skipped;
      } else chosen.push({ path: entry.name, file: entry, isFromFolder: false });
    }
    return { files: chosen, leftOut, folders, notAdded };
  };
}
