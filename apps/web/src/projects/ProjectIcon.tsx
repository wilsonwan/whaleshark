import { folderMarkColors, projectChoicesFeature, type FolderMark } from "@whaleshark/protocol";
import { type ReactElement, useCallback, useState, useSyncExternalStore } from "react";
import { iconPictures } from "../ui/icon-pictures";
import {
  hasFeature,
  joinProjects,
  type JoinedProject,
  type Project,
  type SessionSource,
  type SourceMachine,
  type SourceState,
  splitId,
  useFromSource,
  useMachineRows,
  useSource,
} from "../sessions";
import { cx } from "../ui/classes";
import { changeable } from "./computers";
import { projectLetter } from "./letter";

interface Appearance {
  name: string;
  size?: string;
  quiet?: boolean;
}

function useProjectIcon(source: SessionSource, project: string) {
  return useSyncExternalStore(
    useCallback((changed) => source.watchProjectIcon(project, changed), [source, project]),
    () => source.projectIcon(project),
  );
}

function iconProject(
  root: SessionSource,
  machines: readonly SourceMachine[],
  entry: JoinedProject,
) {
  if (entry.projects.length === 1) return entry.projects[0]!;
  const connected = changeable(root, machines, entry);
  const target = connected.find(({ source }) =>
    hasFeature(source.getConnection(), projectChoicesFeature),
  );
  return target?.project ?? connected[0]?.project ?? entry.projects[0]!;
}

export function JoinedProjectIcon({ entry, size }: { entry: JoinedProject; size?: string }) {
  const root = useSource();
  const project = iconProject(root, useMachineRows(), entry);
  const icon = useProjectIcon(root.forMachine?.(project.machine) ?? root, project.id);
  return <FolderIcon name={entry.name} size={size} icon={icon} />;
}

const joinedIcons = new WeakMap<SourceState, Map<string, Project>>();

function joinedIcon(source: SessionSource, state: SourceState | undefined, project: string) {
  if (!source.forMachine || !state || state.machines.length < 2) return;
  let icons = joinedIcons.get(state);
  if (!icons) {
    icons = new Map();
    for (const entry of joinProjects(state.projects)) {
      const visible = iconProject(source, state.machines, entry);
      for (const { id } of entry.projects) icons.set(id, visible);
    }
    joinedIcons.set(state, icons);
  }
  return icons.get(project);
}

/** Set own for a specific computer's copy. Joined views follow the first writable copy. */
export function ProjectIcon({
  project,
  own,
  ...look
}: Appearance & { project: string; own?: boolean }) {
  const source = useSource();
  const joined = useFromSource((state) => (own ? undefined : joinedIcon(source, state, project)));
  const machine = joined?.machine ?? (source.machineId && splitId(project)?.machine);
  const owner = machine ? (source.forMachine?.(machine) ?? source) : source;
  const icon = useProjectIcon(owner, joined?.id ?? project);
  return <FolderIcon {...look} icon={icon} />;
}

export function folderInk(index: number) {
  const pair = folderMarkColors[index];
  return pair && `light-dark(${pair.light}, ${pair.dark})`;
}

export function FolderIcon({
  icon,
  name,
  size = "size-4",
  quiet = false,
}: Appearance & { icon: FolderMark | string | null }) {
  const box = cx(size, "shrink-0 rounded-mark");
  const tile = cx(box, "@container-size flex items-center justify-center select-none");
  const letter = (
    <span
      aria-hidden
      data-project-icon="tile"
      data-letter={projectLetter(name)}
      className={cx(
        tile,
        "border border-line-strong text-muted before:font-semibold before:text-[length:68cqh] before:leading-none before:content-[attr(data-letter)]",
      )}
    />
  );
  if (typeof icon === "string")
    return <Picture key={icon} url={icon} box={box} quiet={quiet} fallback={letter} />;
  if (!icon) return letter;
  if (icon.kind === "emoji")
    return (
      <span aria-hidden data-project-icon="emoji" className={tile}>
        <span className="text-[length:82cqh] leading-none">{icon.value}</span>
      </span>
    );
  const color = folderInk(icon.color);
  if (!color) return letter;
  if (icon.kind === "symbol") {
    if (!Object.hasOwn(iconPictures, icon.name)) return letter;
    const Symbol = iconPictures[icon.name];
    return Symbol ? (
      <Symbol
        aria-hidden
        data-project-icon="symbol"
        data-symbol={icon.name}
        style={{ color }}
        className={cx(size, "shrink-0")}
      />
    ) : (
      letter
    );
  }
  if (icon.kind === "initials") {
    const two = Array.from(icon.value).length === 2;
    return (
      <span
        aria-hidden
        data-project-icon="initials"
        className={tile}
        style={{ color, backgroundColor: "color-mix(in srgb, currentColor 14%, transparent)" }}
      >
        <bdi
          className={cx(
            "font-semibold leading-none",
            two ? "text-[length:46cqh]" : "text-[length:68cqh]",
          )}
        >
          {icon.value}
        </bdi>
      </span>
    );
  }
  return letter;
}

function Picture({
  url,
  box,
  quiet,
  fallback,
}: {
  url: string;
  box: string;
  quiet: boolean;
  fallback: ReactElement;
}) {
  const [broken, setBroken] = useState(false);
  return broken ? (
    fallback
  ) : (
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
      onError={() => setBroken(true)}
    />
  );
}
