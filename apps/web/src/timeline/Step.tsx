import {
  Bot,
  FileText,
  Globe,
  Lightbulb,
  Pencil,
  Search,
  Terminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { cx } from "../ui/classes";
import type { ToolKind, ToolStatus } from "./model";

const kindIcons: Record<ToolKind | "thinking" | "subagent", LucideIcon> = {
  command: Terminal,
  read: FileText,
  edit: Pencil,
  search: Search,
  fetch: Globe,
  other: Wrench,
  thinking: Lightbulb,
  subagent: Bot,
};

/** What kind of step a line is. It is red for one that failed. */
export function StepIcon({ kind, status }: { kind: keyof typeof kindIcons; status: ToolStatus }) {
  const Icon = kindIcons[kind];
  return (
    <Icon
      aria-hidden
      data-status={status}
      className={cx(
        "size-3.5 shrink-0 stroke-[1.75]",
        status === "failed" ? "text-error" : "text-muted",
      )}
    />
  );
}

export const stepRow = "flex h-7 w-full min-w-0 items-center gap-2 rounded-row px-1.5 text-small";

/** Indents what a step opens to, so that it starts where the words of the step do. */
export const stepPanel = "pr-1.5 pl-7";
