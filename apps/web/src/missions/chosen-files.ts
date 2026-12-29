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

/** What the person chose in the file dialog of the system. */
export function fromDialog(list: Iterable<File>): Chosen {
  const files: ChosenFile[] = [];
  const leftOut = new Set<string>();
  const folders = new Map<string, number>();
  for (const file of list) {
    const isFromFolder = !!file.webkitRelativePath;
    const path = file.webkitRelativePath || file.name;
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

async function childrenOf(folder: FileSystemDirectoryEntry) {
  const reader = folder.createReader();
  const all: FileSystemEntry[] = [];
  for (;;) {
    const some = await new Promise<FileSystemEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (!some.length) return all;
    all.push(...some);
  }
}

const fileOf = (entry: FileSystemFileEntry) =>
  new Promise<File>((resolve, reject) => entry.file(resolve, reject));

async function readFolder(top: FileSystemDirectoryEntry, signal: AbortSignal): Promise<Chosen> {
  const files: ChosenFile[] = [];
  const notAdded: NotAdded[] = [];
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
        const children = await childrenOf(entry as FileSystemDirectoryEntry);
        waiting.push(
          ...children.map((child) => ({ entry: child, path: `${path}/${child.name}` })).reverse(),
        );
      } else
        files.push({ path, file: await fileOf(entry as FileSystemFileEntry), isFromFolder: true });
    } catch {
      notAdded.push({ path, reason: "It could not be read." });
    }
  }
  return { files, leftOut, folders: new Map([[top.name, leftOut]]), notAdded };
}

/**
 * What was dropped. It must be called while the drop is handled, because the browser forgets it
 * afterwards. The returned call goes through the folders.
 */
export function fromDrop({ items, files }: DataTransfer): (signal: AbortSignal) => Promise<Chosen> {
  const single: File[] = [];
  const folders: FileSystemDirectoryEntry[] = [];
  const dropped = [...items].filter(({ kind }) => kind === "file");
  for (const item of dropped) {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) {
      folders.push(entry as FileSystemDirectoryEntry);
      continue;
    }
    const file = item.getAsFile();
    if (file) single.push(file);
  }
  if (!dropped.length) single.push(...files);
  return async (signal) => {
    const parts: Chosen[] = [
      {
        files: single.map((file) => ({ path: file.name, file, isFromFolder: false })),
        leftOut: 0,
        folders: new Map(),
        notAdded: [],
      },
    ];
    for (const folder of folders) parts.push(await readFolder(folder, signal));
    return {
      files: parts.flatMap((part) => part.files),
      leftOut: parts.reduce((sum, part) => sum + part.leftOut, 0),
      folders: new Map(parts.flatMap((part) => [...part.folders])),
      notAdded: parts.flatMap((part) => part.notAdded),
    };
  };
}
