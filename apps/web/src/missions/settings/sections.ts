import type { Mission } from "@whaleshark/protocol";
import {
  Bell,
  BookOpen,
  ChartColumn,
  Folders,
  Settings2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { ComponentType } from "react";
import { Advanced } from "./Advanced";
import { General } from "./General";
import { Memory } from "./Memory";
import { Notifications } from "./Notifications";
import type { ProjectSettingsPlace, ProjectSettingsSection } from "./open";
import { Places } from "./Places";
import { Usage } from "./Usage";

export interface Section {
  value: ProjectSettingsSection;
  label: string;
  Icon: LucideIcon;
  Panel: ComponentType;
  /** Whether it goes on behind the other sections once it was shown, until the dialog is closed. */
  isKept?: boolean;
  /** Whether a line stands above it in the list. */
  isApart?: boolean;
  /** Whether it is there for a project. Always when missing. */
  isThere?: (mission: Mission) => boolean;
}

export const sections: readonly Section[] = [
  { value: "general", label: "General", Icon: Settings2, Panel: General },
  { value: "notifications", label: "Notifications", Icon: Bell, Panel: Notifications },
  { value: "memory", label: "Memory", Icon: BookOpen, Panel: Memory },
  {
    value: "places",
    label: "Places to work",
    Icon: Folders,
    Panel: Places,
    isKept: true,
    isApart: true,
  },
  { value: "usage", label: "Usage", Icon: ChartColumn, Panel: Usage, isApart: true },
  {
    value: "advanced",
    label: "Advanced",
    Icon: Wrench,
    Panel: Advanced,
    isKept: true,
    isThere: ({ pausedAt }) => pausedAt !== undefined,
  },
];

/** The section that is asked for. General when none is, or one that is not there. */
export function sectionOf({ section, part }: ProjectSettingsPlace, shown: readonly Section[]) {
  const asked = section ?? (part === "goal" ? "memory" : "general");
  return shown.find(({ value }) => value === asked) ?? shown[0]!;
}
