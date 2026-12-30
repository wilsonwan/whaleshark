import { render } from "@testing-library/react";
import { onTestFinished, vi } from "vite-plus/test";
import { chooseTerminalSource, type TerminalSource } from "../terminals";
import { createMockTerminalSource } from "../terminals/mock-source";
import { createMockFilesSource } from "../files/mock-source";
import type { FilesSource } from "../files";
import type { Workspace } from "../machines/workspace";
import { App } from "../App";
import type { Desktop, DesktopWindow } from "../desktop/desktop";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import { DictationProvider, type DictationSource } from "../dictation/source";
import { createMockGitSource } from "../git/mock-source";
import type { GitSource } from "../git/source";
import { resetHistory } from "../history/history";
import { addedIsShown } from "../machines";
import { resetBringing, resetFollowedClones } from "../projects";
import { finishGettingStarted } from "../start";
import { initLayout } from "../layout/layout";
import { resetNewSession } from "../new-session/memory";
import type { SessionSource } from "../sessions";
import { createMockSource } from "../sessions/mock";
import { chooseScope } from "../settings/scope";
import { resetOverlays } from "../shell/overlays";
import { initShowOnly } from "../sidebar-filter";
import { initAppearance } from "../theme";
import { resetKeptPlaces } from "../timeline";
import { setupUser } from "./fast-clock";

export {
  createMockDictationSource,
  sampleDictation,
  createMockGitSource,
  createMockSource,
  createMockTerminalSource,
};
export { file, folder, repo, type FolderTree, type TreeFolder } from "../sessions/mock";
export {
  sampleAgents,
  sampleSettings,
  sideReply,
  type MockOptions,
  type MockSource,
} from "../sessions/mock";
export { createWorkspace } from "../machines/workspace";
export { resetToolTabs } from "../shell";
export { openSettings } from "../shell/overlays";
export { currentView, getHistory, goBack, showView } from "../history/history";
export { initLayout, toggleSidebar } from "../layout/layout";

export const newSessionView = () => document.querySelector('[data-view="new-session"]');

export function setWindowSize(width: number, height = 900, notify = true) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", {
    value: height,
    configurable: true,
    writable: true,
  });
  if (notify) window.dispatchEvent(new Event("resize"));
}

export function stubSystemScheme(dark: boolean) {
  const listeners = new Set<() => void>();
  const query = {
    get matches() {
      return dark;
    },
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal("matchMedia", (text: string) =>
    text === "(prefers-color-scheme: dark)" ? query : { ...query, matches: false },
  );
  return (next: boolean) => {
    dark = next;
    for (const listener of listeners) listener();
  };
}

export function fakeDesktopWindow() {
  let maximised = false;
  const listeners = new Set<(maximised: boolean) => void>();
  const window = {
    minimise: vi.fn(),
    toggleMaximise: vi.fn(),
    close: vi.fn(),
    isMaximised: vi.fn(async () => maximised),
    onMaximisedChange: vi.fn((listener: (maximised: boolean) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }),
  } satisfies DesktopWindow;
  const report = (next: boolean) => {
    maximised = next;
    for (const listener of listeners) listener(next);
  };
  return { window, report };
}

/**
  The source is empty unless the test gives its own.
*/
export function renderApp({
  workspace,
  desktop = {},
  width = 1440,
  height = 900,
  source = workspace?.source ?? createMockSource({ projects: [], sessions: [] }),
  dictation = createMockDictationSource({ ticker: () => () => {} }),
  terminals = chooseTerminalSource(desktop, () => createMockTerminalSource(source)),
  files = createMockFilesSource({}),
  git = createMockGitSource({ repositories: {} }),
  fresh = false,
}: {
  /** Starts as a first start would, with Getting started not yet finished. */
  fresh?: boolean;
  workspace?: Workspace;
  desktop?: Desktop;
  width?: number;
  height?: number;
  source?: SessionSource;
  dictation?: DictationSource;
  git?: GitSource;
  files?: FilesSource;
  terminals?: TerminalSource;
} = {}) {
  if (workspace) onTestFinished(() => workspace.close());
  setWindowSize(width, height, false);
  resetOverlays();
  chooseScope(null);
  resetHistory();
  resetNewSession();
  resetFollowedClones();
  resetKeptPlaces();
  resetBringing();
  addedIsShown();
  if (!fresh) finishGettingStarted();
  initAppearance();
  initLayout();
  initShowOnly();
  const user = setupUser();
  const result = render(
    <DictationProvider source={dictation}>
      <App
        workspace={workspace}
        desktop={desktop}
        source={source}
        git={git}
        files={files}
        terminals={terminals}
      />
    </DictationProvider>,
  );
  return { user, source, git, files, terminals, ...result };
}
