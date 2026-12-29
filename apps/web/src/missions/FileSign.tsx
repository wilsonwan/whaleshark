import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { File, FileText, Film, Folder, Globe, Image, Music, type LucideIcon } from "lucide-react";
import { createElement, useEffect, useState } from "react";
import { useNear } from "../ui/use-near";
import { hasSmallPicture, type FileOfProject } from "./library-read";
import { kindOf } from "./library-view";
import { keptPicture, smallPicture } from "./small-pictures";

const signs: Readonly<Record<ReturnType<typeof kindOf>, LucideIcon>> = {
  pictures: Image,
  pages: Globe,
  documents: FileText,
  media: Music,
  other: File,
};

function signOf(entry: MissionLibraryEntry): LucideIcon {
  if (entry.kind === "folder") return Folder;
  if (entry.mediaType?.startsWith("video/")) return Film;
  return signs[kindOf(entry)];
}

/** The sign for the kind of a file or a folder. */
export function KindSign({ entry }: { entry: MissionLibraryEntry }) {
  return createElement(signOf(entry), { "aria-hidden": true });
}

/** The picture itself, small, or the sign for its kind. */
export function FileSign({ file, canRead }: { file: FileOfProject; canRead: boolean }) {
  const { place, near } = useNear();
  const { source, mission, entry } = file;
  const [made, setMade] = useState<{ version: string | null; url: string | undefined }>();
  const kept = made?.version === entry.version ? made.url : keptPicture(file);
  const isWanted = near && canRead && kept === undefined && hasSmallPicture(entry);
  useEffect(() => {
    if (!isWanted) return;
    const left = new AbortController();
    void smallPicture({ source, mission, entry }, left.signal).then((url) => {
      if (!left.signal.aborted && url) setMade({ version: entry.version, url });
    });
    return () => left.abort();
  }, [isWanted, source, mission, entry]);
  return (
    <span
      ref={place}
      className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-row bg-control text-muted [&_svg]:size-4.5 [&_svg]:stroke-[1.5]"
    >
      {kept ? (
        <img alt="" src={kept} draggable={false} className="size-full object-cover" />
      ) : (
        <KindSign entry={entry} />
      )}
    </span>
  );
}
