import { FolderPin, movedPin } from "../folder-pins";
import { useSavedSetting } from "../saved-settings";
import { PinMark } from "./SessionRow";
import { Ellipsis } from "lucide-react";
import { useState, type ReactNode, type RefObject, type HTMLAttributes } from "react";
import { ProjectIcon, showProject } from "../projects";
import { RemoveJoinedDialog } from "../projects/RemoveProjectDialog";
import { openProjectSettings } from "../shell/overlays";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { useSource } from "./data";
import type { JoinedProject } from "./joined";

/** The line above a group of sessions, with what can be done for the group at its end. */
export function GroupHeading({
  drag,
  icon,
  children,
  end,
}: {
  drag?: HTMLAttributes<HTMLLIElement>;
  icon?: ReactNode;
  children: ReactNode;
  end?: ReactNode;
}) {
  return (
    <li
      {...drag}
      className="group/heading flex h-8 min-w-0 items-center gap-1.75 ps-(--sidebar-pad) pt-1 text-small text-muted not-first:mt-1.5 [@media(max-height:780px)]:h-7 [@media(max-height:780px)]:pt-0 [@media(max-height:780px)]:not-first:mt-0 [&_svg]:shrink-0"
    >
      {icon}
      <span role="heading" aria-level={2} className="min-w-0 flex-1 truncate">
        {children}
      </span>
      {end}
    </li>
  );
}

export function ProjectGroupHeading({
  entry,
  pinKeys,
  visiblePins,
  dragged,
  machine,
}: {
  entry: JoinedProject;
  pinKeys: string[] | undefined;
  visiblePins: string[];
  dragged: RefObject<string[] | null>;
  /** The computer's name, given when another project has the same name. */
  machine: string | undefined;
}) {
  const [pins, setPins] = useSavedSetting("sidebar.pinnedFolders");
  const index = pinKeys ? visiblePins.indexOf(pinKeys[0]!) : -1;
  const pinned = index >= 0;
  const root = useSource();
  const project = entry.projects[0]!;
  const source = root.forMachine?.(project.machine) ?? root;
  const [removing, setRemoving] = useState(false);
  return (
    <GroupHeading
      drag={
        pinned && pinKeys
          ? {
              draggable: true,
              onDragStart: () => {
                dragged.current = pinKeys;
              },
              onDragOver: (event) => {
                if (dragged.current && dragged.current[0] !== pinKeys[0]) event.preventDefault();
              },
              onDrop: (event) => {
                if (!dragged.current) return;
                event.preventDefault();
                setPins(movedPin(pins, dragged.current, pinKeys[0]!));
                dragged.current = null;
              },
              onDragEnd: () => {
                dragged.current = null;
              },
              onKeyDown: (event) => {
                if (
                  !event.altKey ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.shiftKey ||
                  (event.key !== "ArrowUp" && event.key !== "ArrowDown")
                )
                  return;
                event.preventDefault();
                event.stopPropagation();
                const target = visiblePins[index + (event.key === "ArrowUp" ? -1 : 1)];
                if (target) setPins(movedPin(pins, pinKeys, target));
              },
            }
          : undefined
      }
      icon={<ProjectIcon project={project.id} name={entry.name} />}
      end={
        <>
          {pinned && <PinMark />}
          <Menu
            align="end"
            trigger={
              <IconButton
                label={`Actions for ${entry.name}`}
                icon={<Ellipsis />}
                className="opacity-0 group-hover/heading:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100"
              />
            }
          >
            <FolderPin pinKeys={pinKeys} />
            <MenuItem onClick={() => openProjectSettings(project.id, source)}>
              Folder settings
            </MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => setRemoving(true)}>Remove folder…</MenuItem>
          </Menu>
          {removing && <RemoveJoinedDialog entry={entry} onClose={() => setRemoving(false)} />}
        </>
      }
    >
      <button
        type="button"
        className="max-w-full truncate rounded-mark hover:text-primary"
        onClick={() => showProject(entry.id)}
      >
        <bdi>{entry.name}</bdi>
      </button>
      {machine && (
        <>
          {" on "}
          <bdi>{machine}</bdi>
        </>
      )}
    </GroupHeading>
  );
}
