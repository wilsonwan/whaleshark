import { useDeliveryChoice, useMergeArchive } from "./scope";
import { useSavedSetting } from "../saved-settings";
import { ArrowLeft, Search } from "lucide-react";
import { AwayBar } from "../composer";
import { useDesktop } from "../connection";
import { useSource } from "../sessions";
import { Button } from "@base-ui/react/button";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { findSettings, findShortcuts, openSetting, type SettingsItem } from "./search";
import { revealSetting, settingControl } from "./reveal";
import {
  closeSettings,
  focusAfterClose,
  getOverlays,
  openSettings,
  showSettingsPage,
  useOverlays,
  type SettingsPage,
} from "../shell/overlays";
import { leaveAgent, useAgentsPlace } from "../agents";
import { cx } from "../ui/classes";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Mark, Marked } from "../ui/Mark";
import { useWaitingUpdate } from "../update";
import { HelpDialogs } from "../help/HelpMenu";
import { addProjectButtonMark } from "./ProjectsPage";
import { LeftOut, MachineScope } from "./MachineCaption";
import { categoriesOn, innerPages, pagesOn } from "./pages";

/** The least width that shows the list beside the page, in pixels. Below it they take turns. */
const listBesideFrom = 760;

const pageColumn = "mx-auto w-full max-w-[920px]";

export function SettingsWindow({ inUse }: { inUse: string }) {
  useSavedSetting("keyboard.shortcuts");
  const { settings, setting } = useOverlays();
  const source = useSource();
  const [lastPage, setLastPage] = useState<SettingsPage>(settings ?? "general");
  if (settings !== null && settings !== lastPage) setLastPage(settings);
  const shown = settings ?? lastPage;
  const inner = innerPages.find((entry) => entry.id === shown);
  const pages = pagesOn(useDesktop().platform);
  const page = inner ?? pages.find((entry) => entry.id === shown) ?? pages[0]!;
  const popup = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!setting) return;
    return revealSetting(() => content.current, setting.name);
  }, [setting]);
  const { agent } = useAgentsPlace();
  useLayoutEffect(() => {
    if (agent !== null && content.current) content.current.scrollTop = 0;
  }, [agent]);
  const [beside, measure] = useListBeside();
  const [choosing, setChoosing] = useState(false);
  const [place, setPlace] = useState({ settings, setting });
  if (place.settings !== settings || place.setting !== setting) {
    setPlace({ settings, setting });
    setChoosing(false);
  }
  const update = useWaitingUpdate();
  const listShown = beside || choosing;
  const pageShown = beside || !choosing;
  const turnTo = (list: boolean) => {
    if (beside) return;
    flushSync(() => setChoosing(list));
    popup.current
      ?.querySelector<HTMLElement>(list ? "[aria-current=page]" : `[${backMark}]`)
      ?.focus();
  };
  const initialFocus = () => {
    const wanted = getOverlays().setting;
    if (wanted) return settingControl(popup.current, wanted.name) ?? true;
    if (!getOverlays().focusAddProject) return beside || popup.current;
    return popup.current?.querySelector<HTMLElement>(`[${addProjectButtonMark}]`) ?? true;
  };
  return (
    <DialogFrame
      ref={(element) => {
        popup.current = element;
        return measure(element);
      }}
      initialFocus={initialFocus}
      open={settings !== null}
      onOpenChange={(open) => {
        if (!open) closeSettings();
      }}
      finalFocus={focusAfterClose}
      className="settings-layer flex-row overflow-hidden"
    >
      {listShown && (
        <SettingsSidebar
          page={inner?.parent.id ?? page.id}
          alone={!beside}
          onPage={() => turnTo(false)}
          onItem={() => setChoosing(false)}
        />
      )}
      {pageShown && (
        <div className="flex min-w-0 flex-1 flex-col">
          <AwayBar className="border-b border-line" />
          <div className="relative flex h-14 shrink-0 items-center px-5.5">
            <div
              className={cx(pageColumn, "flex items-center gap-1.5 pr-[clamp(0px,492px-50%,32px)]")}
            >
              {inner ? (
                <IconButton
                  autoFocus
                  label={`Back to ${inner.parent.title}`}
                  icon={<ArrowLeft aria-hidden />}
                  onClick={() => openSettings(inner.parent.id, inner.title)}
                />
              ) : (
                !beside && (
                  <IconButton
                    {...{ [backMark]: "" }}
                    label={update ? `All settings, ${update.words}` : "All settings"}
                    icon={
                      <Marked tone={update?.tone}>
                        <ArrowLeft aria-hidden />
                      </Marked>
                    }
                    onClick={() => turnTo(true)}
                  />
                )
              )}
              <DialogTitle className="truncate text-heading">{page.title}</DialogTitle>
              {"machines" in page && page.machines && (
                <MachineScope own={page.machines === "own"} />
              )}
            </div>
            <div className="absolute right-2.5">
              <DialogCloseButton />
            </div>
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
      )}
      <HelpDialogs inSettings />
    </DialogFrame>
  );
}

const backMark = "data-settings-back";

/** Whether the element is wide enough for both columns, and a ref callback that measures it. */
function useListBeside() {
  const [beside, setBeside] = useState(true);
  const measure = useCallback((element: HTMLElement | null) => {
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
  }, []);
  return [beside, measure] as const;
}

function SettingsSidebar({
  page,
  alone,
  onPage,
  onItem,
}: {
  page: SettingsPage;
  /** Whether it takes the whole window, with the page out of sight. */
  alone: boolean;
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
  const { platform } = useDesktop();
  const deliveryChoice = useDeliveryChoice();
  const mergeArchive = useMergeArchive();
  const update = useWaitingUpdate();
  const [query, setQuery] = useState("");
  const terms = query.trim().toLowerCase().split(/\s+/);
  const items = [
    ...findSettings(query, platform, deliveryChoice, mergeArchive),
    ...findShortcuts(query),
  ];
  const categories = categoriesOn(platform)
    .map((category) => ({
      ...category,
      pages: category.pages.filter((entry) => {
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
      className={cx(
        "flex flex-col gap-2 overflow-hidden bg-window px-3 py-3.5",
        alone ? "min-w-0 flex-1 rounded-dialog" : "w-60 shrink-0 rounded-l-dialog",
      )}
    >
      {alone && <AwayBar className="-mx-3 -mt-3.5 border-b border-line" />}
      {alone && (
        <div className="flex items-center justify-between pl-2.5">
          <DialogTitle className="text-heading">Settings</DialogTitle>
          <DialogCloseButton />
        </div>
      )}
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
            if (event.nativeEvent.isComposing) return;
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
