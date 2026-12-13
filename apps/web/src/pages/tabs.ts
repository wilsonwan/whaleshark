import { handleShortcut } from "../commands/keyboard";
import { commands } from "../commands/registry";
import { parseShortcut, shortcutCode } from "../commands/shortcuts";
import type { SessionSource } from "../sessions/data";
import {
  getToolsTab,
  selectToolsTab,
  showToolsTab,
  subscribeToolsTab,
  type ToolsTab,
} from "../shell/tools-tab";
import type { TimelineItem } from "../timeline/model";
import type { DesktopPages, PageKey, PageStatus } from "./desktop";

interface Summary {
  page: string;
  title: string;
  rev?: number;
  removed: boolean;
}

export interface PageTab extends Summary {
  value: ToolsTab;
  used: number;
  key?: PageKey;
  status: PageStatus | { state: "idle" | "loading" };
}

function stopped(tab: PageTab) {
  return tab.status.state === "blocked" || tab.status.state === "stopped";
}

let serial = 0;

export class PageTabs {
  machine: string;
  session: string;
  desktop?: DesktopPages;
  selected: ToolsTab = "git";
  #tabs: PageTab[] = [];
  #listeners = new Set<() => void>();
  #used = 0;
  private readonly raw: string;
  constructor(machine: string, session: string, desktop?: DesktopPages, raw = session) {
    this.raw = raw;
    this.machine = machine;
    this.session = session;
    this.desktop = desktop;
  }
  snapshot = () => this.#tabs;
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  #publish() {
    this.#tabs = [...this.#tabs];
    for (const listener of this.#listeners) listener();
  }
  #release(tab: PageTab) {
    if (tab.key) this.desktop?.close(tab.key);
    tab.key = undefined;
  }
  #reset(tab: PageTab) {
    this.#release(tab);
    tab.status = { state: tab.removed ? "removed" : "idle" };
  }
  show(summary: Summary) {
    if (summary.removed) return;
    let tab = this.#tabs.find((t) => t.page === summary.page);
    if (!tab) {
      if (this.#tabs.length === 8)
        this.close(this.#tabs.reduce((a, b) => (a.used < b.used ? a : b)));
      tab = {
        ...summary,
        value: `page:${JSON.stringify([this.machine, this.session, summary.page])}`,
        used: 0,
        status: { state: "idle" },
      };
      this.#tabs.push(tab);
    } else if (summary.rev !== undefined) {
      this.#update(tab, summary, true);
    } else {
      tab.title = summary.title;
      if (
        tab.removed ||
        tab.status.state === "removed" ||
        (tab.status.state === "error" && tab.status.code === "page_removed")
      ) {
        tab.removed = false;
        tab.rev = undefined;
        this.#reset(tab);
      }
    }
    tab.used = ++this.#used;
    this.#publish();
    showToolsTab(tab.value);
    queueMicrotask(() => {
      if (this.selected === tab.value)
        document
          .querySelector<HTMLElement>('[aria-label="Tool tabs"] [aria-selected="true"]')
          ?.focus();
    });
  }
  close(tab: PageTab) {
    this.#release(tab);
    this.#tabs = this.#tabs.filter((t) => t !== tab);
    if (this.selected === tab.value) selectToolsTab("git");
    this.#publish();
  }
  load(tab: PageTab) {
    if (!this.desktop || !this.#tabs.includes(tab)) return;
    this.#release(tab);
    const { machine } = this;
    const session = this.raw;
    tab.key = { machine, session, page: tab.page, load: ++serial, rev: tab.rev };
    tab.status = { state: "loading" };
    this.desktop.open(tab.key);
    this.#publish();
  }
  #update(tab: PageTab, item: Summary, snapshot: boolean) {
    if (item.rev === undefined || item.rev <= (tab.rev ?? 0)) return;
    const firstRevision = tab.rev === undefined;
    tab.title = item.title;
    tab.rev = item.rev;
    tab.removed = item.removed;
    if (snapshot && firstRevision && stopped(tab) && !item.removed) return;
    this.#reset(tab);
  }
  #changed(item: TimelineItem, snapshot = false) {
    if (item.kind !== "page") return;
    const tab = this.#tabs.find((t) => t.page === item.page);
    if (!tab) return;
    this.#update(tab, item, snapshot);
    this.#publish();
  }
  attach(source: SessionSource) {
    selectToolsTab(this.selected);
    const unselect = subscribeToolsTab(() => {
      this.selected = getToolsTab();
      const tab = this.#tabs.find((t) => t.value === this.selected);
      if (tab) tab.used = ++this.#used;
    });
    const unwatch = source.subscribeTimeline(this.session, {
      item: (item) => this.#changed(item),
      reload: (page) => {
        for (const tab of this.#tabs) {
          if (stopped(tab)) continue;
          tab.rev = undefined;
          tab.removed = false;
          this.#reset(tab);
        }
        for (const item of page.items) this.#changed(item, true);
        this.#publish();
      },
    });
    const registered = commands.flatMap((command) => {
      if (!command.shortcut) return [];
      const combo = parseShortcut(command.shortcut);
      return [{ ...combo, code: shortcutCode(combo.key), release: "press" in command }];
    });
    this.desktop?.shortcuts(registered);
    const unlisten = this.desktop?.onChange((event) => {
      const tab = this.#tabs.find((t) => t.key?.load === event.load);
      if (!tab) return;
      if (event.state === "shortcut") {
        if (tab.value !== this.selected) return;
        if (event.shortcut === "escape")
          document.querySelector<HTMLElement>("[data-focus-page]")?.focus();
        else {
          const combo = registered[event.shortcut];
          if (combo)
            handleShortcut(
              new KeyboardEvent("keydown", {
                key: combo.key,
                code: combo.code,
                ctrlKey: combo.ctrl,
                altKey: combo.alt,
                shiftKey: combo.shift,
              }),
            );
        }
        return;
      }
      if (event.state === "ready" && event.title !== undefined) tab.title = event.title;
      if (event.state === "evicted") this.#reset(tab);
      else tab.status = event;
      this.#publish();
    });
    return () => {
      unwatch();
      unselect();
      unlisten?.();
      for (const tab of this.#tabs) {
        if (stopped(tab)) this.#release(tab);
        else {
          tab.removed = false;
          this.#reset(tab);
        }
      }
      this.#publish();
      selectToolsTab("git");
    };
  }
}
