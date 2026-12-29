import { Clock, Monitor, Moon, Settings, Sun } from "lucide-react";
import { untilWoken } from "@whaleshark/protocol";
import type { ReactNode } from "react";
import type { Command } from "../commands/registry";
import { composerOf, focusComposer } from "../composer/focus";
import { directorySummary } from "../connection";
import { showView } from "../history/history";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import type { MachinesStore } from "../machines/store";
import { chooseTarget, newMachine, newSessionKey } from "../new-session";
import { showProject } from "../projects";
import { ProjectIcon } from "../projects/ProjectIcon";
import {
  joinProjects,
  canWaitForPerson,
  chooseTime,
  chooseTimeName,
  type JoinedProject,
  type openedSession,
  type Project,
  ready,
  snoozeChoices,
  snoozeUntil,
  type SourceState,
  untilWokenName,
} from "../sessions";
import { actOnOpenSession } from "../sessions/open-actions";
import { closePalette, paletteInvoker } from "../shell/overlays";
import { openSetting, type SettingsItem } from "../settings/search";
import { readSavedSetting, writeSavedSetting } from "../saved-settings/store";
import type { Mode } from "../theme";
import type { AutomationName } from "./automations";

export type Step =
  | "new-session"
  | "project"
  | "appearance"
  | "automation"
  | "connection"
  | "mission"
  | "snooze";

export const stepTitles: Record<Step, string> = {
  "new-session": "New session in…",
  project: "Go to folder…",
  appearance: "Colour mode…",
  automation: "Open automation…",
  connection: "Go to connection…",
  mission: "Search in a project…",
  snooze: "Snooze this session…",
};

const stepWords: Record<Step, readonly string[]> = {
  "new-session": ["start", "create", "folder", "project", "chat", "task"],
  project: ["project", "page", "go", "show"],
  appearance: ["theme", "color", "dark", "light", "system", "appearance"],
  automation: ["schedule", "find", "show"],
  mission: ["find", "thread", "conversation", "filter"],
  connection: ["machine", "computer", "server", "switch", "filter"],
  snooze: ["session", "later", "remind", "hide"],
};

export interface Choice {
  key: string;
  title: string;
  detail?: string;
  icon: ReactNode;
  current?: boolean;
  run: () => void;
}

export interface ChoiceGroup {
  value: string;
  choices: Choice[];
}

export function stepCommand(step: Step, available: boolean): Command {
  return {
    id: "palette." + step,
    title: stepTitles[step],
    words: stepWords[step],
    available: () => available,
    run: () => undefined,
  };
}

export function stepOf(command: Command): Step | undefined {
  return (Object.keys(stepTitles) as Step[]).find((step) => command.id === "palette." + step);
}

const iconClass = "size-4 shrink-0 text-muted";

function machineName(state: SourceState | undefined, id: string) {
  return state?.machines.find((machine) => machine.id === id)?.name ?? id;
}

export function newSessionFolders(state: SourceState | undefined) {
  return joinProjects(state?.projects ?? []).flatMap(({ id, projects }) => {
    const active = projects.filter((row) => !row.archived);
    return active[0] ? [{ id, name: active[0].name, projects: active }] : [];
  });
}

export function projectChoice(state: SourceState | undefined, entry: JoinedProject): Choice {
  const machines = state?.machines ?? [];
  const chosen = newMachine();
  const isConnected = ({ machine }: Project) =>
    machines.some((row) => row.id === machine && row.active && ready(row.connection));
  const project =
    entry.projects.find((one) => one.machine === chosen && isConnected(one)) ??
    entry.projects.find(isConnected) ??
    entry.projects[0]!;
  return {
    key: `project:${entry.id}`,
    title: entry.name,
    detail:
      machines.length > 1
        ? entry.projects.map(({ machine }) => machineName(state, machine)).join(", ")
        : "New session",
    icon: <ProjectIcon project={project.id} name={entry.name} />,
    run: () => {
      chooseTarget(project.machine, project.id);
      showView({ kind: "new" });
      focusComposer(newSessionKey);
      closePalette({ focus: () => composerOf(newSessionKey) });
    },
  };
}

export function projectGroups(state: SourceState | undefined): ChoiceGroup[] {
  const choices = newSessionFolders(state).map((entry) => projectChoice(state, entry));
  const isAlone = (state?.machines.length ?? 0) < 2;
  return [
    {
      value: "Folders",
      choices: isAlone ? choices.map((choice) => ({ ...choice, detail: undefined })) : choices,
    },
  ];
}

/** The projects, each to open its page. */
export function projectPageGroups(state: SourceState | undefined): ChoiceGroup[] {
  return [
    {
      value: "Folders",
      choices: joinProjects(state?.projects ?? []).map((entry) => ({
        key: `project-page:${entry.id}`,
        title: entry.name,
        icon: <ProjectIcon project={entry.projects[0]!.id} name={entry.name} />,
        run: () => showProject(entry.id),
      })),
    },
  ];
}

export function settingChoice(item: SettingsItem): Choice {
  const { page, name } = item;
  return {
    key: `setting:${page}:${name}`,
    title: name,
    detail: "Setting",
    icon: <Settings aria-hidden className={iconClass} strokeWidth={1.75} />,
    run: () => {
      openSetting(item);
      closePalette();
    },
  };
}

export function automationChoice(
  state: SourceState | undefined,
  { machine, id, name }: AutomationName,
): Choice {
  return {
    key: `automation:${machine}:${id}`,
    title: name,
    detail: (state?.machines.length ?? 0) > 1 ? machineName(state, machine) : "Automation",
    icon: <Clock aria-hidden className={iconClass} strokeWidth={1.75} />,
    run: () => {
      showView({ kind: "schedules", machine, id });
      closePalette();
    },
  };
}

const modes: { mode: Mode; title: string; Icon: typeof Sun }[] = [
  { mode: "system", title: "System", Icon: Monitor },
  { mode: "light", title: "Light", Icon: Sun },
  { mode: "dark", title: "Dark", Icon: Moon },
];

/** The same as in the Snooze menus. `refresh` draws the list again after one of its times passed. */
export function snoozeChoiceList(
  opened: ReturnType<typeof openedSession>,
  refresh: () => void,
): Choice[] {
  if (!opened) return [];
  const icon = <Clock aria-hidden className={iconClass} strokeWidth={1.75} />;
  const now = Date.now();
  const choices = snoozeChoices(readSavedSetting("sessions.snoozeTimes"), now);
  return [
    ...choices.map(({ time, name, when }) => ({
      key: "snooze:" + JSON.stringify(time),
      title: name,
      detail: when,
      icon,
      run: () => {
        const until = snoozeUntil(time, Date.now());
        if (until === undefined) return refresh();
        closePalette();
        actOnOpenSession("snooze", until);
      },
    })),
    ...(canWaitForPerson(opened.source, [opened.session])
      ? [
          {
            key: "snooze:woken",
            title: untilWokenName,
            icon,
            run: () => {
              closePalette();
              actOnOpenSession("snooze", untilWoken);
            },
          },
        ]
      : []),
    {
      key: "snooze:choose",
      title: chooseTimeName,
      icon,
      run: () => {
        const invoker = paletteInvoker();
        closePalette({ focus: () => null });
        actOnOpenSession("snooze", chooseTime, invoker);
      },
    },
  ];
}

export function appearanceChoices(): Choice[] {
  const current = readSavedSetting("theme");
  return modes.map(({ mode, title, Icon }) => ({
    key: "appearance:" + mode,
    title,
    detail: mode === current ? "In use" : undefined,
    current: mode === current,
    icon: <Icon aria-hidden className={iconClass} strokeWidth={1.75} />,
    run: () => {
      writeSavedSetting("theme", mode);
      closePalette();
    },
  }));
}

export function connectionChoices(
  state: SourceState | undefined,
  store: MachinesStore | null,
): Choice[] {
  if (!state || !store) return [];
  const choose = (id: string | null) => () => {
    store.desktop.choose(id);
    closePalette();
  };
  return [
    {
      key: "connection:",
      title: "All connections",
      detail: state.filter === null ? "Shown" : undefined,
      current: state.filter === null,
      icon: <Monitor aria-hidden className={iconClass} strokeWidth={1.75} />,
      run: choose(null),
    },
    ...state.machines.map((machine) => ({
      key: "connection:" + machine.id,
      title: machine.name,
      detail: directorySummary(machine).text,
      current: state.filter === machine.id,
      icon: <ConnectionIcon machine={machine.id} className={iconClass} />,
      run: choose(machine.id),
    })),
  ];
}
