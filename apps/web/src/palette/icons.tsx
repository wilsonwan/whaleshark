import {
  Archive,
  ArrowLeftRight,
  ChevronRight,
  Bot,
  CircleHelp,
  Clock,
  BellDot,
  Download,
  FileText,
  FolderPlus,
  FolderTree,
  GitBranch,
  GitPullRequest,
  Globe,
  MessageSquare,
  Monitor,
  PanelLeft,
  Settings,
  SquareTerminal,
  SunMoon,
  type LucideIcon,
} from "lucide-react";

const byArea: Record<string, LucideIcon> = {
  settings: Settings,
  help: CircleHelp,
  update: Download,
  project: FolderPlus,
  schedules: Clock,
  bots: Bot,
  session: MessageSquare,
  layout: PanelLeft,
  terminal: SquareTerminal,
  history: ArrowLeftRight,
  appearance: SunMoon,
  browser: Globe,
  files: FileText,
  git: GitBranch,
  worktrees: FolderTree,
  forge: GitPullRequest,
  sidebar: Monitor,
};

const steps: Record<string, LucideIcon> = {
  "palette.new-session": MessageSquare,
  "palette.appearance": SunMoon,
  "palette.automation": Clock,
  "palette.connection": Monitor,
  "palette.snooze": Clock,
  "session.archive": Archive,
  "session.nextRequest": BellDot,
};

function iconFor(id: string): LucideIcon {
  return steps[id] ?? byArea[id.split(".")[0]!.split(":")[0]!] ?? ChevronRight;
}

/** The icon for a command, from the area its id names before the first dot. */
export function commandIcon(id: string, className: string) {
  const Icon = iconFor(id);
  return <Icon aria-hidden className={className} strokeWidth={1.75} />;
}
