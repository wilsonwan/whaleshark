import type { MissionNoticeLevel } from "@whaleshark/protocol";
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  Mail,
  MailOpen,
  Palette,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Settings,
} from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { MenuItem, MenuSeparator } from "../ui/Menu";
import type { Project } from "./acts";
import { CopyLink } from "./CopyLink";
import { NoticeMenu } from "./NoticeMenu";

/** What the entries do where the menu was opened. */
export interface ProjectDoing {
  pin: (isPinned: boolean) => void;
  markUnread: (unread: boolean) => void;
  rename: () => void;
  look: () => void;
  /** Absent where the project has no place of its own. */
  move?: (() => void) | undefined;
  settings: () => void;
  /** The menu stays open after it, until that fails. */
  notices: (level: MissionNoticeLevel) => void;
  pause: (isPaused: boolean) => void;
  /** The menu stays open while the link is copied and after it, until that fails. */
  copies: (work: Promise<string>) => void;
  /** Asks first. */
  archive: () => void;
  bringBack: () => void;
}

interface Entry {
  name: string;
  icon: ReactNode;
  letter?: string;
  off: boolean;
  run: () => void;
  /** Whether a line stands above it. */
  apart?: boolean;
  /** Whether the entry for notifications stands above it, before the line. */
  isAfterNotices?: boolean;
}

/** Where "Copy link" stands among the entries. */
const link = "link";

function entriesOf(project: Project, doing: ProjectDoing): (Entry | typeof link)[] {
  const { data, coordinator, isAway, isBusy } = project;
  const off = isAway || isBusy;
  const settings = {
    name: "Project settings",
    icon: <Settings />,
    letter: "S",
    off: false,
    run: doing.settings,
  };
  if (data.archivedAt !== null)
    return [
      link,
      settings,
      {
        name: "Bring back",
        icon: <ArchiveRestore />,
        letter: "A",
        off,
        run: doing.bringBack,
        isAfterNotices: true,
      },
    ];
  const isPinned = project.pinnedAt !== null;
  const { unread } = project;
  const { move } = doing;
  const isPaused = !!data.pausedAt;
  const pause = {
    name: isPaused ? "Resume" : "Pause",
    icon: isPaused ? <Play /> : <Pause />,
    off,
    run: () => doing.pause(!isPaused),
  };
  const last = { apart: true, isAfterNotices: true };
  const canPause = data.pausedAt !== undefined;
  return [
    {
      name: isPinned ? "Unpin" : "Pin",
      icon: isPinned ? <PinOff /> : <Pin />,
      letter: "P",
      off: off || !coordinator,
      run: () => doing.pin(!isPinned),
    },
    {
      name: unread ? "Mark as read" : "Mark as unread",
      icon: unread ? <MailOpen /> : <Mail />,
      letter: "U",
      off: off || !coordinator,
      run: () => doing.markUnread(!unread),
    },
    link,
    { name: "Rename", icon: <Pencil />, letter: "R", off, run: doing.rename, apart: true },
    { name: "Icon and colour", icon: <Palette />, off, run: doing.look },
    ...(move ? [{ name: "Move", icon: <ArrowUpDown />, letter: "M", off: false, run: move }] : []),
    settings,
    ...(canPause ? [{ ...pause, ...last }] : []),
    {
      name: "Archive the project",
      icon: <Archive />,
      letter: "A",
      off,
      run: doing.archive,
      ...(!canPause && last),
    },
  ];
}

/** What a person can do with a project, wherever it is shown. */
export function ProjectItems({ project, doing }: { project: Project; doing: ProjectDoing }) {
  const entries = entriesOf(project, doing);
  return entries.map((entry) => {
    if (entry === link) return <CopyLink key={link} project={project} copies={doing.copies} />;
    const { name, icon, letter, off, run, apart, isAfterNotices } = entry;
    return (
      <Fragment key={name}>
        {isAfterNotices && <NoticeMenu project={project} onChange={doing.notices} />}
        {apart && <MenuSeparator />}
        <MenuItem icon={icon} letter={letter} disabled={off} onClick={run}>
          {name}
        </MenuItem>
      </Fragment>
    );
  });
}
