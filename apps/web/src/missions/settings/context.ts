import {
  createContext,
  useContext,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import type { MissionDetail } from "../../sessions";
import type { Project } from "../acts";
import type { Draft, Drafts } from "./drafts";
import type { ProjectSettingsPlace, ProjectSettingsSection } from "./open";

/** A memory file that was removed, with what is needed to bring it back. */
export interface RemovedFile {
  file: MissionDetail["files"][number];
  text: string;
}

/** What every section of the settings of a project works with. */
export interface Settings {
  project: Project;
  detail: MissionDetail;
  section: ProjectSettingsSection;
  /** Why nothing can be changed. */
  locked: "archived" | "away" | undefined;
  /** Whether a control has room beside its label. */
  isWide: boolean;
  drafts: Drafts;
  /** Where the dialog was asked to be last. */
  at: ProjectSettingsPlace;
  goTo: (at: ProjectSettingsPlace) => void;
  /** Asks what to do with the words of a field, and then does `next` unless the person keeps them. */
  ask: (draft: Draft, next?: () => void) => void;
  /** Closes the settings, after the question about unsaved words, and then goes on to `next`. */
  leave: (next: () => void) => void;
  /** The memory file that is open in the section about the memory. */
  file: string | undefined;
  openFile: (name: string | undefined) => void;
  /** The file that was left last, whose row gets the focus. */
  lastFile: RefObject<string | undefined>;
  /** The memory files that were removed since the section about the memory was opened. */
  removed: readonly RemovedFile[];
  setRemoved: Dispatch<SetStateAction<readonly RemovedFile[]>>;
  /** The folders, by their ids in the source, that are not at their places any more. */
  missing: ReadonlySet<string>;
  lookAgain: () => void;
}

export const SettingsContext = createContext<Settings | null>(null);

export function useSettings(): Settings {
  const settings = useContext(SettingsContext);
  if (!settings) throw new Error("This is only drawn in the settings of a project.");
  return settings;
}
