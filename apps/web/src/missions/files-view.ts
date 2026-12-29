import { useState } from "react";
import { isRecord, keptOnDevice, oneOf } from "./kept";
import type { FileSort } from "./library-view";

export const fileSorts: readonly { value: FileSort; label: string }[] = [
  { value: "name", label: "Name" },
  { value: "added", label: "Date added" },
];

interface KeptView {
  sort: FileSort;
  hidesChat?: true | undefined;
}

const kept = keptOnDevice("whaleshark.project-files", (stored): KeptView => {
  const { sort, hidesChat } = isRecord(stored) ? stored : {};
  return {
    sort: oneOf(fileSorts, sort, "added"),
    ...(hidesChat === true && { hidesChat }),
  };
});

/** How the person sorts the files of every project, kept on this device. */
export const useFileSort = () => ({
  sort: kept.use().sort,
  sortBy: (sort: FileSort) => kept.keep({ sort }),
});

/** Whether a conversation stands beside the files that are open, kept on this device. */
export const useChatBesideFile = () => ({
  isShown: !kept.use().hidesChat,
  show: (isShown: boolean) => kept.keep({ hidesChat: isShown ? undefined : true }),
});

const openFolders = new Map<string, string>();

/** The folder that is open in a project, by its key, for as long as the window is. */
export function useOpenFolder(project: string) {
  const [folder, setFolder] = useState(openFolders.get(project) ?? "");
  return {
    folder,
    openFolder: (path: string) => {
      openFolders.set(project, path);
      setFolder(path);
    },
  };
}

export const resetOpenFolders = () => openFolders.clear();
