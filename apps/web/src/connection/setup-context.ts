import { createContext, useContext } from "react";
import type { Desktop, Progress, SetupReply, SetupReport } from "../desktop";

export interface Row {
  info?: SetupReport;
  needsProbe?: boolean;
  result?: SetupReply;
  failedProbe?: "automatic" | "manual";
  progress?: Progress;
  /** The last install on another computer failed, and the person did not dismiss it. */
  installFailed?: boolean | "replace";
}
export interface Setup {
  desktop: Desktop;
  rows: Record<string, Row>;
  run: (
    id: string,
    step: Progress["step"],
    task: () => Promise<SetupReply>,
    automatic?: boolean,
    restored?: Progress,
  ) => void;
  ready: boolean;
  install: (id: string, how?: "replace" | "again") => void;
  cancelInstall: (id: string) => void;
  dismiss: (id: string) => void;
}
export const SetupContext = createContext<Setup>({
  desktop: {},
  rows: {},
  ready: false,
  cancelInstall: () => {},
  install: () => {},
  run: () => {},
  dismiss: () => {},
});

export function useDesktop() {
  return useContext(SetupContext).desktop;
}
