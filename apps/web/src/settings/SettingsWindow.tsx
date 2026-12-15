import { Search } from "lucide-react";
import { McpPage } from "../mcp/McpPage";
import { useSource } from "../sessions/data";
import { Button } from "@base-ui/react/button";
import { useRef, useState } from "react";
import {
  closeSettings,
  focusAfterClose,
  getOverlays,
  showSettingsPage,
  useOverlays,
  type SettingsPage,
} from "../shell/overlays";
import { AgentTools } from "./AgentTools";
import { AgentsPage } from "../agents/Agents";
import { cx } from "../ui/classes";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../ui/Dialog";
import { ConnectionsPage } from "./ConnectionsPage";
import { DictationPage } from "./DictationPage";
import { WordListPage } from "./WordListPage";
import { GeneralPage } from "./GeneralPage";
import { NotificationsPage } from "./NotificationsPage";
import { addProjectButtonMark, ProjectsPage } from "./ProjectsPage";
import { SessionsPage } from "./SessionsPage";
import { ShortcutsPage } from "./ShortcutsPage";

interface PageEntry {
  id: SettingsPage;
  title: string;
  render: () => React.ReactNode;
}

interface Category {
  title: string;
  pages: readonly PageEntry[];
}

/** The categories in order. A category with no pages is not shown. */
export const settingsCategories: readonly Category[] = [
  {
    title: "App",
    pages: [
      { id: "general", title: "General", render: () => <GeneralPage /> },
      { id: "shortcuts", title: "Shortcuts", render: () => <ShortcutsPage /> },
      { id: "notifications", title: "Notifications", render: () => <NotificationsPage /> },
    ],
  },
  {
    title: "Voice",
    pages: [
      { id: "dictation", title: "Dictation", render: () => <DictationPage /> },
      { id: "word-list", title: "Word list", render: () => <WordListPage /> },
    ],
  },
  {
    title: "Workspace",
    pages: [
      { id: "projects", title: "Projects", render: () => <ProjectsPage /> },
      { id: "connections", title: "Connections", render: () => <ConnectionsPage /> },
    ],
  },
  {
    title: "Agents",
    pages: [
      { id: "agents", title: "Agents", render: () => <AgentsPage /> },
      { id: "mcp", title: "MCP Servers", render: () => <McpPage /> },
      { id: "agent-tools", title: "Agent Tools", render: () => <AgentTools /> },
      { id: "sessions", title: "Sessions", render: () => <SessionsPage /> },
    ],
  },
];

const pages = settingsCategories.flatMap((category) => category.pages);

export function SettingsWindow() {
  const { settings } = useOverlays();
  const source = useSource();
  const [lastPage, setLastPage] = useState<SettingsPage>(settings ?? "general");
  if (settings !== null && settings !== lastPage) setLastPage(settings);
  const page = pages.find((entry) => entry.id === (settings ?? lastPage)) ?? pages[0]!;
  const popup = useRef<HTMLDivElement>(null);
  const initialFocus = () => {
    const { focusAddProject, addMachine } = getOverlays();
    if (!focusAddProject) return true;
    const buttons = popup.current?.querySelectorAll<HTMLElement>(`[${addProjectButtonMark}]`);
    if (!buttons) return true;
    return (
      [...buttons].find((button) => button.dataset.addProject === addMachine) ?? buttons[0] ?? true
    );
  };
  return (
    <DialogFrame
      ref={popup}
      initialFocus={initialFocus}
      open={settings !== null}
      onOpenChange={(open) => {
        if (!open) closeSettings();
      }}
      finalFocus={focusAfterClose}
      className="settings-layer flex-row overflow-hidden"
    >
      <SettingsSidebar page={page.id} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-11 shrink-0 items-center gap-3  pr-2.5 pl-5.5">
          <DialogTitle className="min-w-0 flex-1 truncate text-title">{page.title}</DialogTitle>
          <DialogCloseButton />
        </div>
        <div
          key={page.id === "connections" ? page.id : source.routeKey}
          className="min-h-0 flex-1 overflow-y-auto px-5.5 py-2"
        >
          {page.render()}
        </div>
      </div>
    </DialogFrame>
  );
}

function SettingsSidebar({ page }: { page: SettingsPage }) {
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/);
  const categories = settingsCategories
    .map((category) => ({
      ...category,
      pages: category.pages.filter((entry) => {
        const text = [category.title, entry.title, searchTerms[entry.id]].join(" ").toLowerCase();
        return terms.every((term) => text.includes(term));
      }),
    }))
    .filter((category) => category.pages.length);
  return (
    <nav
      aria-label="Settings pages"
      className="flex w-[224px] shrink-0 flex-col gap-2 overflow-hidden  bg-surface px-2.5 py-1.5"
    >
      <label className="flex h-8 shrink-0 items-center gap-2 rounded-lg border border-line bg-elevated px-2.5 text-small text-muted focus-within:border-accent-border">
        <Search aria-hidden className="size-3.5 shrink-0" />
        <input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings…"
          className="min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-muted"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape" && query) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
            if (event.key === "Enter" && categories[0]?.pages[0])
              showSettingsPage(categories[0].pages[0].id);
          }}
        />
      </label>
      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto">
        {!categories.length && (
          <p role="status" className="px-2.5 text-small text-muted">
            No matching settings
          </p>
        )}
        {categories.map((category) => (
          <div key={category.title} className="flex flex-col">
            <h2 className="px-2.5 pb-1 text-micro text-subtle uppercase">{category.title}</h2>
            <ul className="flex flex-col gap-0.5">
              {category.pages.map((entry) => (
                <li key={entry.id}>
                  <Button
                    aria-current={entry.id === page ? "page" : undefined}
                    onClick={() => showSettingsPage(entry.id)}
                    className={cx(
                      "flex h-7.5 w-full items-center rounded-md border border-transparent px-2.5",
                      "text-left text-ui text-muted transition-colors select-none hover:text-primary",
                      "aria-[current=page]:border-line aria-[current=page]:bg-active aria-[current=page]:text-primary",
                    )}
                  >
                    <span className="min-w-0 truncate">{entry.title}</span>
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}

const searchTerms: Partial<Record<SettingsPage, string>> = {
  general:
    "appearance theme light dark sidebar group sessions security permissions session defaults worktrees fetch updates about",
  shortcuts: "keyboard hotkeys",
  connections: "machines local remote ssh",
  dictation: "microphone speech",
  "word-list": "vocabulary",
  sessions: "usage limit reset continue snooze",
};
