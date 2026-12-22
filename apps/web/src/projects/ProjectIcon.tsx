import { useCallback, useState, useSyncExternalStore } from "react";
import { useSource } from "../sessions/data";
import { cx } from "../ui/classes";
import { projectTile } from "./tile";

/** The project's own icon, or its letter tile in a box of the same size. */
export function ProjectIcon({
  project,
  name,
  size = "size-4",
}: {
  project: string;
  name: string;
  size?: string;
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
        className={cx(box, "object-contain")}
        onError={() => setBroken(url)}
      />
    );
  const { colour, letter } = projectTile(name);
  return (
    <span
      aria-hidden
      data-project-icon="tile"
      data-letter={letter}
      style={{ backgroundColor: `var(--project-${colour})` }}
      className={cx(
        box,
        "@container-size flex items-center justify-center text-project-fg select-none before:font-semibold before:text-[length:68cqh] before:leading-none before:content-[attr(data-letter)]",
      )}
    />
  );
}
