import {
  useDeliveryChoice,
  useMergeArchive,
  useServerDiscovery,
  useAutoPullAvailable,
  useTitleInstructionsAvailable,
  useWindowsShellTarget,
} from "./scope";
import { useSavedSetting } from "../saved-settings";
import { ArrowLeft, ChevronDown, Search, X } from "lucide-react";
import { useHubNow } from "../hub";
import { useDesktop } from "../connection";
import { useSource } from "../sessions";
import { Button } from "@base-ui/react/button";
import { Activity, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { findSettings, findShortcuts, openSetting, type SettingsItem } from "./search";
import { revealSetting, settingControl } from "./reveal";
import {
  closeSettings,
  overlayOpen,
  backToSettings,
  showSettingsPage,
  useOverlays,
  type SettingsPage,
} from "../shell";
import { leaveAgent, useAgentsPlace } from "../agents";
import { layerVisible } from "../ui/dialog-open";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Mark, Marked } from "../ui/Mark";
import { useWaitingUpdate } from "../update";
import { HelpDialogs } from "../help/HelpMenu";
import { addProjectButtonMark } from "./ProjectsPage";
import { LeftOut, MachineScope } from "./MachineCaption";
import { categoriesOn, innerPages, pagesOn, speechPages } from "./pages";

/** The least width that shows the list beside the page, in pixels. Below it the page picker folds up. */
const listBesideFrom = 760;

const pageColumn = "mx-auto w-full max-w-[920px]";

export function SettingsWindow({ inUse }: { inUse: string }) {
  useSavedSetting("keyboard.shortcuts");
  const { settings, lastSettings } = useOverlays();
  if (!lastSettings) return null;
  return (
    <Activity mode={settings ? "visible" : "hidden"}>
      <SettingsPageView shown={lastSettings} inUse={inUse} />
    </Activity>
  );
}

function SettingsPageView({ shown, inUse }: { shown: SettingsPage; inUse: string }) {
  const { setting, focusAddProject, settingsParents } = useOverlays();
  const source = useSource();
  const hub = useHubNow();
  const inner = innerPages.find((entry) => entry.id === shown);
  const { platform, browser } = useDesktop();
  const pages = pagesOn(platform).filter(
    (entry) => entry.id !== "browser" || typeof browser?.pane?.website === "function",
  );
  const page = inner ?? pages.find((entry) => entry.id === shown) ?? pages[0]!;
  const parent = inner?.parent ?? pages.find((item) => item.id === settingsParents?.at(-1));
  const root = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!setting) return;
    return revealSetting(() => content.current, setting.name);
  }, [setting]);
  const { agent } = useAgentsPlace();
  const previousAgent = useRef(agent);
  useLayoutEffect(() => {
    if (agent && previousAgent.current !== agent && content.current) content.current.scrollTop = 0;
    previousAgent.current = agent;
  }, [agent]);
  const beside = useListBeside(root);
  const [query, setQuery] = useState("");
  const [choosing, setChoosing] = useState(false);
  const update = useWaitingUpdate();
  const picker = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || element.contains(document.activeElement)) return;
    (picker.current ?? element.querySelector<HTMLElement>("nav input") ?? element).focus({
      preventScroll: true,
    });
  }, [beside]);
  useLayoutEffect(() => {
    setChoosing(false);
    if (focusAddProject)
      root.current?.querySelector<HTMLElement>(`[${addProjectButtonMark}]`)?.focus();
    else if (setting) settingControl(content.current, setting.name)?.focus({ preventScroll: true });
  }, [shown, setting, focusAddProject]);
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        overlayOpen() ||
        [
          ...document.querySelectorAll<HTMLElement>(
            '[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[data-request-card]',
          ),
        ].some(layerVisible)
      )
        return;
      event.preventDefault();
      if (choosing && !beside) {
        setChoosing(false);
        picker.current?.focus();
      } else closeSettings();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [choosing, beside]);
  const selectPage = () => {
    if (beside) return;
    setChoosing(false);
    picker.current?.focus();
  };
  return (
    <div
      role="group"
      data-settings-page=""
      aria-label={page.title}
      tabIndex={-1}
      ref={root}
      className="relative flex min-h-0 flex-1 overflow-hidden border-t border-line"
      onBlur={(event) => {
        if (!(
          event.relatedTarget instanceof Element &&
          event.relatedTarget.closest("[data-settings-picker]")
        ))
          setChoosing(false);
      }}
    >
      {(beside || choosing) && (
        <SettingsSidebar
          page={
            settingsParents?.[0] ??
            parent?.id ??
            (!query.trim() && speechPages.some((child) => child.id === page.id)
              ? "speech"
              : page.id)
          }
          compact={!beside}
          query={query}
          setQuery={setQuery}
          onPage={selectPage}
          onItem={() => setChoosing(false)}
        />
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="mx-auto flex h-14 w-full shrink-0 items-center gap-1.5 px-3 sm:px-5.5 min-[1920px]:max-w-[calc(920px+11*var(--spacing))]">
          <div className={cx(pageColumn, "flex min-w-0 items-center gap-1.5")}>
            {parent && (
              <IconButton
                autoFocus
                label={`Back to ${parent.title}`}
                icon={<ArrowLeft aria-hidden />}
                onClick={() => backToSettings(parent.id, page.title)}
              />
            )}
            <h2 aria-label={page.title} className="min-w-0 truncate text-heading">
              {beside ? (
                page.title
              ) : (
                <Button
                  ref={picker}
                  data-settings-picker=""
                  aria-expanded={choosing}
                  aria-label={update ? `All settings, ${update.words}` : "All settings"}
                  className="flex h-8 max-w-full items-center gap-1.5 rounded-row bg-control px-2 text-ui font-medium hover:bg-hover"
                  onClick={() => {
                    flushSync(() => setChoosing(!choosing));
                    if (!choosing) {
                      const nav = root.current?.querySelector("nav");
                      (
                        nav?.querySelector<HTMLElement>("[aria-current=page]") ??
                        nav?.querySelector("input")
                      )?.focus();
                    }
                  }}
                >
                  <span className="truncate">{page.title}</span>
                  <Marked tone={update?.tone}>
                    <ChevronDown aria-hidden className="size-4" />
                  </Marked>
                </Button>
              )}
            </h2>
            {"machines" in page && page.machines && !(page.id === "mcp" && hub?.used) && (
              <MachineScope own={page.machines === "own"} />
            )}
          </div>
          <IconButton label="Close" icon={<X aria-hidden />} onClick={closeSettings} />
        </div>
        <div
          ref={content}
          key={"holdsAll" in page && page.holdsAll ? page.id : `${page.id} ${source.routeKey}`}
          className="min-h-0 flex-1 overflow-y-auto px-5.5 py-2"
        >
          <div className={pageColumn}>
            {setting?.because && page.id === shown ? (
              <p className="py-1.5 text-small text-muted">{setting.because}</p>
            ) : null}
            {"machines" in page && page.machines === "all" && <LeftOut />}
            {page.render(inUse)}
          </div>
        </div>
      </div>
      <HelpDialogs inSettings />
    </div>
  );
}

function useListBeside(root: RefObject<HTMLElement | null>) {
  const [beside, setBeside] = useState(true);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    const update = () => {
      const width = element.clientWidth;
      setBeside(width === 0 || width >= listBesideFrom);
    };
    update();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [root]);
  return beside;
}

function SettingsSidebar({
  page,
  compact,
  query,
  setQuery,
  onPage,
  onItem,
}: {
  page: SettingsPage;
  compact: boolean;
  query: string;
  setQuery: (query: string) => void;
  onPage: () => void;
  /** After a single setting was opened, which takes the focus itself. */
  onItem: () => void;
}) {
  const show = (page: SettingsPage) => {
    showSettingsPage(page);
    if (page === "agents") leaveAgent();
    onPage();
  };
  const showItem = (item: SettingsItem) => {
    openSetting(item);
    onItem();
  };
  const { platform, browser } = useDesktop();
  const deliveryChoice = useDeliveryChoice();
  const mergeArchive = useMergeArchive();
  const serverDiscovery = useServerDiscovery();
  const titleInstructions = useTitleInstructionsAvailable();
  const windowsShell = useWindowsShellTarget();
  const autoPull = useAutoPullAvailable();
  const update = useWaitingUpdate();
  const terms = query.trim().toLowerCase().split(/\s+/);
  const items = [
    ...findSettings(
      query,
      platform,
      deliveryChoice,
      mergeArchive,
      serverDiscovery,
      titleInstructions,
      !!windowsShell,
      autoPull,
    ),
    ...findShortcuts(query),
  ];
  const categories = categoriesOn(platform)
    .map((category) => ({
      ...category,
      pages: category.pages.filter((entry) => {
        if (entry.id === "browser" && !browser?.pane?.website) return false;
        if (!query.trim() && speechPages.some((child) => child.id === entry.id)) return false;
        const text = [category.title, entry.title, entry.terms].join(" ").toLowerCase();
        return (
          terms.every((term) => text.includes(term)) || items.some((item) => item.page === entry.id)
        );
      }),
    }))
    .filter((category) => category.pages.length);
  return (
    <nav
      aria-label="Settings pages"
      data-settings-picker=""
      className={cx(
        "flex flex-col gap-2 overflow-hidden bg-window px-3 py-3.5",
        compact
          ? "absolute inset-x-3 top-12 z-10 max-h-[calc(100%-4rem)] rounded-dialog border border-line shadow-lg"
          : "w-60 shrink-0 border-r border-line",
      )}
    >
      <label className="flex h-8.5 shrink-0 items-center gap-2 rounded-full bg-control px-3.5 text-ui text-muted has-focus-visible:outline-2 has-focus-visible:outline-accent">
        <Search aria-hidden className="size-3.5 shrink-0" />
        <input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          className="min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-muted"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && query) {
              event.preventDefault();
              event.stopPropagation();
              setQuery("");
            }
            if (event.key !== "Enter") return;
            event.preventDefault();
            const page = categories[0]?.pages[0];
            const item = items.find((entry) => entry.page === page?.id);
            if (item) showItem(item);
            else if (page) show(page.id);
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
          <div
            key={category.title}
            className={cx("flex flex-col", !category.title && "border-t border-line pt-2")}
          >
            {category.title && (
              <h2 className="px-2.5 pb-1 text-small text-muted">{category.title}</h2>
            )}
            <ul className="flex flex-col gap-0.5">
              {category.pages.map((entry) => (
                <li key={entry.id}>
                  <Button
                    aria-current={entry.id === page ? "page" : undefined}
                    onClick={() => show(entry.id)}
                    className={cx(
                      "flex h-8.5 w-full items-center gap-2.5 rounded-row px-2.5",
                      "text-left text-ui text-muted transition-colors select-none hover:bg-hover hover:text-primary",
                      "aria-[current=page]:bg-chosen aria-[current=page]:text-primary",
                    )}
                  >
                    <entry.icon aria-hidden className="size-4 shrink-0 stroke-[1.75]" />
                    <span className="min-w-0 truncate">{entry.title}</span>
                    {update && entry.id === "about" && (
                      <>
                        <span className="sr-only">, {update.words}</span>
                        <Mark tone={update.tone} className="ml-auto" />
                      </>
                    )}
                  </Button>
                  {items.some((item) => item.page === entry.id) && (
                    <ul aria-label={`Settings on ${entry.title}`} className="flex flex-col">
                      {items
                        .filter((item) => item.page === entry.id)
                        .map((item) => (
                          <li key={item.name}>
                            <Button
                              onClick={() => showItem(item)}
                              className="flex min-h-7 w-full items-center rounded-row py-1 pr-2.5 pl-5 text-left text-small text-muted hover:bg-hover hover:text-primary"
                            >
                              {item.name}
                            </Button>
                          </li>
                        ))}
                    </ul>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </nav>
  );
}
