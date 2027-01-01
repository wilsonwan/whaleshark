import { FolderPin } from "../folder-pins";
import type { FolderMove } from "./FolderMoves";
import { PinMark } from "./SessionRow";
import { Ellipsis } from "lucide-react";
import type { ReactNode, HTMLAttributes } from "react";
import { ProjectIcon, showProject, useFolderArchive } from "../projects";
import { openProjectSettings } from "../shell/overlays";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { useSource } from "./data";
import type { JoinedProject } from "./joined";

/** The line above a group of sessions, with what can be done for the group at its end. */
export function GroupHeading({
  drag,
  icon,
  children,
  end,
}: {
  drag?: HTMLAttributes<HTMLLIElement> | undefined;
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
  drop,
  pinKeys,
  pinned,
  move,
  machine,
}: {
  drop?: HTMLAttributes<HTMLLIElement> | undefined;
  entry: JoinedProject;
  pinKeys: string[] | undefined;
  pinned: boolean;
  move: FolderMove | undefined;
  /** The computer's name, given when another project has the same name. */
  machine: string | undefined;
}) {
  const root = useSource();
  const project = entry.projects[0]!;
  const source = root.forMachine?.(project.machine) ?? root;
  const archive = useFolderArchive(entry);
  const heading = (
    <GroupHeading
      drag={{ ...move?.drag, ...drop }}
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
            {archive.menu}
          </Menu>
        </>
      }
    >
      <button
        type="button"
        className="max-w-full truncate rounded-mark hover:text-primary"
        aria-keyshortcuts={move ? "Alt+ArrowUp Alt+ArrowDown" : undefined}
        onKeyDown={move?.onKeyDown}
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
  return (
    <>
      {heading}
      {archive.failure && (
        <li role="alert" className="px-(--sidebar-pad) text-small text-error wrap-anywhere">
          {archive.failure}
        </li>
      )}
    </>
  );
}
