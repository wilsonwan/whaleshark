import { entryPath } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useSource, type FolderEntry, type FolderListing, type Outcome } from "../sessions";
import { typedPlace } from "./FolderDialog";

const followTypingMs = 300;

export interface TypedFolder extends FolderEntry {
  path: string;
}

/** The folders that a path being typed may mean, the one it names exactly first. */
export function useTypedFolders(text: string) {
  const source = useSource();
  const place = typedPlace(text);
  const folder = place?.folder ?? null;
  const hidden = place?.pick?.startsWith(".") === true;
  const key = `${hidden} ${folder}`;
  const [read, setRead] = useState<{ key: string; reply: Outcome<FolderListing> }>();
  const waits = folder !== null && read?.key !== key;
  useEffect(() => {
    if (!waits) return;
    let current = true;
    const timer = setTimeout(() => {
      void source.listFolder({ path: folder!, hidden }).then((reply) => {
        if (current) setRead({ key, reply });
      });
    }, followTypingMs);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [source, waits, folder, hidden, key]);

  if (!place) return null;
  if (!read || waits) return { isLooking: true, folders: [], problem: undefined };
  if (!read.reply.ok) return { isLooking: false, folders: [], problem: read.reply.failure.message };
  const listing = read.reply.value;
  const start = place.pick?.toLowerCase() ?? "";
  const inside = listing.entries
    .filter(({ name }) => name.toLowerCase().startsWith(start))
    .map((entry) => ({ ...entry, path: entryPath(listing.path, entry.name) }));
  const itself: TypedFolder[] =
    place.pick === undefined
      ? [
          {
            name: listing.path,
            path: listing.path,
            git: false,
            link: false,
            readable: true,
            ...(listing.project !== undefined && { project: listing.project }),
          },
        ]
      : [];
  const isExact = ({ name }: TypedFolder) => name === place.pick;
  return {
    isLooking: false,
    folders: [...itself, ...inside.filter(isExact), ...inside.filter((one) => !isExact(one))],
    problem: undefined,
  };
}
