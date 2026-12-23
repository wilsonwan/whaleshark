import { useCallback, useState, useSyncExternalStore } from "react";
import { useSource } from "../sessions";
import { cx } from "../ui/classes";
import { projectLetter } from "./letter";

/**
  The project's own icon, or its letter in a grey box of the same size. The own icon of a quiet one is
  grey until the pointer is on the card around it.
*/
export function ProjectIcon({
  project,
  name,
  size = "size-4",
  quiet = false,
}: {
  project: string;
  name: string;
  size?: string;
  quiet?: boolean;
}) {
  const source = useSource();
  const url = useSyncExternalStore(
    useCallback((changed) => source.watchProjectIcon(project, changed), [source, project]),
    () => source.projectIcon(project),
  );
  const [broken, setBroken] = useState<string | null>(null);
  const box = cx(size, "shrink-0 rounded-mark");
  if (url !== null && url !== broken)
    return (
      <img
        alt=""
        data-project-icon="image"
        draggable={false}
        src={url}
        className={cx(
          box,
          "object-contain",
          quiet &&
            "opacity-70 grayscale transition-[filter,opacity] group-hover/card:opacity-100 group-hover/card:grayscale-0",
        )}
        onError={() => setBroken(url)}
      />
    );
  return (
    <span
      aria-hidden
      data-project-icon="tile"
      data-letter={projectLetter(name)}
      className={cx(
        box,
        "@container-size flex items-center justify-center border border-line-strong text-muted select-none before:font-semibold before:text-[length:68cqh] before:leading-none before:content-[attr(data-letter)]",
      )}
    />
  );
}
