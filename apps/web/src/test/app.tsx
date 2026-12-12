import { render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { vi } from "vite-plus/test";
import { chooseTerminalSource } from "../terminals/choose";
import { createMockTerminalSource } from "../terminals/mock-source";
import type { TerminalSource } from "../terminals/source";
import { createMockFilesSource } from "../files/mock-source";
import type { FilesSource } from "../files/source";
import type { Workspace } from "../machines/workspace";
import { App } from "../App";
import type { Desktop, DesktopWindow } from "../desktop/desktop";
import { createMockDictationSource } from "../dictation/mock-source";
import { DictationProvider, type DictationSource } from "../dictation/source";
import { createMockGitSource } from "../git/mock-source";
import type { GitSource } from "../git/source";
import { resetHistory } from "../history/history";
import { initLayout } from "../layout/layout";
import { resetNewSession } from "../new-session/memory";
import type { SessionSource } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { resetOverlays } from "../shell/overlays";
import { initAppearance } from "../theme/appearance";

export const newSessionView = () => document.querySelector('[data-view="new-session"]');

/** Sets the window's size, as the browser reports it, and tells listeners it changed. */
export function setWindowSize(width: number, height = 900, notify = true) {
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true, writable: true });
  Object.defineProperty(window, "innerHeight", {
    value: height,
    configurable: true,
    writable: true,
  });
  if (notify) window.dispatchEvent(new Event("resize"));
}

/** Makes the system colour scheme dark or light, and returns a way to change it later. */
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

/** A desktop interface that records what the app asks of the window. */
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
  /** Reports a change made by the window manager. */
  const report = (next: boolean) => {
    maximised = next;
    for (const listener of listeners) listener(next);
  };
  return { window, report };
}

/**
  Starts the app as main.tsx does: appearance and layout first, then the first render. The
  source is empty unless the test gives its own.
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
}: {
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
  setWindowSize(width, height, false);
  resetOverlays();
  resetHistory();
  resetNewSession();
  initAppearance();
  initLayout();
  const user = userEvent.setup();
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
