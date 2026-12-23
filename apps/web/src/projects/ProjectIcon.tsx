import { useCallback, useState, useSyncExternalStore } from "react";
import { useSource } from "../sessions";
import { cx } from "../ui/classes";
import { projectTile } from "./tile";

/**
  The project's own icon, or its letter tile in a box of the same size. A quiet one has a grey letter,
  and its own icon is grey unless `awake`, or while the pointer is on the card around it.
*/
export function ProjectIcon({
  project,
  name,
  size = "size-4",
  quiet = false,
  awake = false,
}: {
  project: string;
  name: string;
  size?: string;
  quiet?: boolean;
  awake?: boolean;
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
            !awake &&
            "opacity-70 grayscale transition-[filter,opacity] group-hover/card:opacity-100 group-hover/card:grayscale-0",
        )}
        onError={() => setBroken(url)}
      />
    );
  const { colour, letter } = projectTile(name);
  return (
    <span
      aria-hidden
      data-project-icon="tile"
      data-letter={letter}
      style={quiet ? undefined : { backgroundColor: `var(--project-${colour})` }}
      className={cx(
        box,
        "@container-size flex items-center justify-center select-none before:font-semibold before:text-[length:68cqh] before:leading-none before:content-[attr(data-letter)]",
        quiet ? "border border-line-strong text-muted" : "text-project-fg",
      )}
    />
  );
}
