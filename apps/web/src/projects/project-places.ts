import { newProjectsFolder, type Result } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useSource, type Outcome, type Project, type SessionSource } from "../sessions";
import { named, useGitFolderSearch, type FoundFolder } from "./git-folder-search";
import { useOffersProjectPlaces } from "./new-folder";

const askAgainMs = 1500;

type Places = Result<"projects.places">;

/**
  The folders of the source's computer where projects may come from, without those that are one. An
  older server knows only the Git folders, which then stand for those where agents worked before.
*/
export function useProjectPlaces(shown: boolean, projects: readonly Project[]) {
  const source = useSource();
  const offers = useOffersProjectPlaces();
  const asks = offers && shown;
  const [read, setRead] = useState<{ source: SessionSource; reply?: Outcome<Places> }>({ source });
  if (read.source !== source) setRead({ source });
  useEffect(() => {
    if (!asks) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let current = true;
    async function ask() {
      const reply = await source.projectPlaces();
      if (!current) return;
      setRead((before) => (reply.ok || !before.reply?.ok ? { source, reply } : before));
      if (reply.ok && !reply.value.complete) timer = setTimeout(() => void ask(), askAgainMs);
    }
    void ask();
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, asks]);

  const { here, windows } = useGitFolderSearch(shown, projects);
  const taken = new Set(projects.map(({ path }) => path));
  const places = read.reply?.ok ? read.reply.value : undefined;
  const listed = (folders: Places["before"]) =>
    folders.filter(({ path }) => !taken.has(path)).map((folder) => named(folder, places!.home));
  const before = places ? listed(places.before) : [];
  const inUsual = places ? listed(places.inUsual) : [];
  return {
    before: offers ? before : here.folders,
    beforeTitle: offers ? "Agents worked here before" : "Git folders",
    usual: places?.usual ?? newProjectsFolder,
    inUsual,
    windows,
    /** Every folder known, each once, for the search by name. */
    all: distinct([...before, ...inUsual, ...here.folders, ...windows.folders]),
    isLooking: asks ? !read.reply || places?.complete === false : here.looking,
    problem: read.reply && !read.reply.ok ? read.reply.failure.message : undefined,
  };
}

const distinct = (folders: readonly FoundFolder[]) => [
  ...new Map(folders.toReversed().map((folder) => [folder.path, folder])).values(),
];

/** The entries that hold every word typed, those with them in their name first. */
export function matchingByName<T extends { name: string; shown: string }>(
  entries: readonly T[],
  typed: string,
): T[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  const holds = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  return [
    ...entries.filter(({ name }) => holds(name)),
    ...entries.filter(({ name, shown }) => !holds(name) && holds(shown)),
  ];
}
