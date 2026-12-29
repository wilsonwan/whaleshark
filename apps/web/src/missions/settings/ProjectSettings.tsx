import { Tabs } from "@base-ui/react/tabs";
import {
  Activity,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { seenView, useHistory } from "../../history";
import { useMachineName } from "../../machines";
import { SourceProvider, useSource } from "../../sessions";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/classes";
import { DialogCloseButton, DialogFrame, DialogTitle } from "../../ui/Dialog";
import { Mark } from "../../ui/Mark";
import { archive, type Project } from "../acts";
import { StateBar } from "../StateBar";
import { useMission, useProject } from "../use";
import { SettingsContext, type RemovedFile, type Settings } from "./context";
import { createDrafts, problemOf, type Draft } from "./drafts";
import { useMissingFolders, usePlaces } from "./missing-folders";
import {
  closeProjectSettings,
  useOpenedSettings,
  type OpenedSettings,
  type ProjectSettingsPlace,
} from "./open";
import { sectionOf, sections } from "./sections";
import { WordsQuestion } from "./WordsQuestion";

/** The settings of a project, wherever they were asked for. They wait behind those of the app. */
export function ProjectSettings() {
  const opened = useOpenedSettings();
  const source = useSource();
  const isBehind = seenView(useHistory()).kind === "settings";
  useLayoutEffect(() => closeProjectSettings, []);
  if (!opened) return null;
  const { machine, id } = opened.place;
  return (
    <Activity mode={isBehind ? "hidden" : "visible"}>
      <SourceProvider source={source.forMachine?.(machine) ?? source}>
        <Shown key={`${machine}/${id}`} opened={opened} />
      </SourceProvider>
    </Activity>
  );
}

/** From this width on, in pixels, the list of sections stands beside the section. */
const listBesideFrom = 640;

/** Whether the element has room for the list beside the section. */
function useIsWide(element: HTMLElement | null) {
  const [isWide, setWide] = useState(true);
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => {
      const { offsetWidth } = element;
      setWide(offsetWidth === 0 || offsetWidth >= listBesideFrom);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return isWide;
}

interface Question {
  drafts: readonly Draft[];
  /** Whether it was asked because the dialog is to close. */
  isClosing: boolean;
  next: (() => void) | undefined;
}

function Shown({ opened }: { opened: OpenedSettings }) {
  const { place, at, opener } = opened;
  const project = useProject(place.machine, place.id);
  const shown = useMission(place.id);
  const [popup, setPopup] = useState<HTMLDivElement | null>(null);
  const isWide = useIsWide(popup);
  const [drafts] = useState(createDrafts);
  const [question, setQuestion] = useState<Question>();
  const isClosing = useRef(false);
  const isLeaving = useRef(false);
  const isGone = !project;
  useEffect(() => {
    if (isGone) closeProjectSettings();
  }, [isGone]);

  const ask = useCallback(
    (next: Question) => {
      drafts.isAsking = true;
      setQuestion(next);
    },
    [drafts],
  );
  const answer = useCallback(
    (then?: () => void) => {
      drafts.isAsking = false;
      setQuestion(undefined);
      then?.();
    },
    [drafts],
  );
  const close = useCallback(
    async (goOn?: () => void) => {
      if (isClosing.current) return;
      isClosing.current = true;
      const ready = drafts.unsaved().filter((draft) => problemOf(draft) === undefined);
      await Promise.all(ready.map((draft) => draft.save()));
      isClosing.current = false;
      const next = () => {
        isLeaving.current = !!goOn;
        closeProjectSettings();
        goOn?.();
      };
      const left = drafts.unsaved();
      if (left.length) ask({ drafts: left, isClosing: true, next });
      else next();
    },
    [drafts, ask],
  );
  const askAbout = useCallback(
    (draft: Draft, next?: () => void) => ask({ drafts: [draft], isClosing: false, next }),
    [ask],
  );

  const leave = useCallback((next: () => void) => void close(next), [close]);

  if (!project || !shown) return null;
  const { detail, failure, store } = shown;
  return (
    <DialogFrame
      open
      ref={setPopup}
      onOpenChange={(open) => !open && void close()}
      initialFocus={() => startOf(popup, at) ?? popup}
      finalFocus={() => !isLeaving.current && (opener?.() ?? true)}
      className="top-1/2 left-1/2 h-200 max-h-[calc(100dvh-64px)] w-240 max-w-[calc(100vw-64px)] -translate-1/2 overflow-hidden"
    >
      <div className="flex shrink-0 items-start gap-3 pt-3.5 pr-3.5 pb-3 pl-6">
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate text-title">Project settings</DialogTitle>
          <p className="truncate text-small text-muted">{project.data.title}</p>
        </div>
        <DialogCloseButton />
      </div>
      {detail ? (
        <Loaded {...{ opened, project, detail, drafts, isWide, popup, ask: askAbout, leave }} />
      ) : project.isAway ? (
        <div className="px-6 py-3">
          <AwayBar
            machine={place.machine}
            words="The settings of this project can be read once it is back."
          />
        </div>
      ) : failure ? (
        <div role="alert" className="flex flex-col items-start gap-2 px-6 py-3">
          {failure}
          <Button size="small" onClick={() => store.retry(place.id)}>
            Try again
          </Button>
        </div>
      ) : (
        <p role="status" className="px-6 py-3 text-muted">
          Reading the project…
        </p>
      )}
      {question && (
        <WordsQuestion
          drafts={question.drafts}
          onKeep={() => answer()}
          onDiscard={() => {
            for (const draft of question.drafts) draft.discard();
            answer(question.next);
          }}
          onSave={() => {
            const { drafts: asked, next } = question;
            answer();
            void Promise.all(asked.map((draft) => draft.save())).then((saved) => {
              if (saved.every(Boolean)) next?.();
            });
          }}
        />
      )}
    </DialogFrame>
  );
}

/** What gets the focus first: the text that is asked for, or the chosen section in the list. */
const startOf = (popup: HTMLElement | null, { part }: ProjectSettingsPlace) =>
  (part && popup?.querySelector<HTMLElement>(`[data-part="${part}"]`)) ??
  popup?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');

function Loaded({
  opened,
  project,
  detail,
  drafts,
  isWide,
  popup,
  ask,
  leave,
}: Pick<Settings, "project" | "detail" | "drafts" | "isWide" | "ask" | "leave"> & {
  opened: OpenedSettings;
  popup: HTMLElement | null;
}) {
  const { mission } = detail;
  const [from, setFrom] = useState(opened.at);
  const [at, setAt] = useState(opened.at);
  const [file, setFile] = useState<string>();
  const lastFile = useRef<string>(undefined);
  const [removed, setRemoved] = useState<readonly RemovedFile[]>([]);
  const [seen, setSeen] = useState<ReadonlySet<Settings["section"]>>(new Set());
  if (from !== opened.at) {
    setFrom(opened.at);
    setAt(opened.at);
  }
  const shown = sections.filter(({ isThere }) => isThere?.(mission) ?? true);
  const { value: section } = sectionOf(at, shown);
  if (!seen.has(section)) setSeen(new Set([...seen, section]));
  if (section !== "memory" && removed.length) setRemoved([]);
  const locked = project.isAway
    ? "away"
    : mission.archivedAt !== null || project.data.archivedAt !== null
      ? "archived"
      : undefined;
  const { places } = usePlaces(project.machine, mission);
  const { missing, lookAgain } = useMissingFolders(places);
  const hasGone = missing.size > 0 || !!mission.goneFolders?.length;
  const unsaved = useSyncExternalStore(drafts.subscribe, drafts.unsaved);

  useLayoutEffect(() => {
    const { activeElement: active } = document;
    if (active === popup || active === document.body) startOf(popup, opened.at)?.focus();
  }, [popup, opened]);

  useLayoutEffect(() => {
    popup
      ?.querySelector('[role="tab"][aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [popup, section, isWide]);

  const goTo = useCallback((next: ProjectSettingsPlace) => {
    if (next.part === "goal") setFile(undefined);
    setAt(next);
  }, []);
  const openFile = useCallback((name: string | undefined) => {
    setFile((before) => {
      if (name === undefined) lastFile.current = before;
      return name;
    });
  }, []);
  const settings: Settings = {
    project,
    detail,
    section,
    locked,
    isWide,
    drafts,
    at,
    goTo,
    ask,
    leave,
    file,
    openFile,
    lastFile,
    removed,
    setRemoved,
    missing,
    lookAgain,
  };
  return (
    <SettingsContext value={settings}>
      <Tabs.Root
        value={section}
        onValueChange={(value: Settings["section"]) => goTo({ section: value })}
        orientation={isWide ? "vertical" : "horizontal"}
        className={cx("flex min-h-0 min-w-0 flex-1", isWide ? "flex-row" : "flex-col")}
      >
        <Tabs.List
          activateOnFocus
          aria-label="Sections"
          className={cx(
            "flex shrink-0",
            isWide
              ? "w-47.5 flex-col gap-0.5 overflow-y-auto px-3 pt-1 pb-4"
              : "gap-1 overflow-x-auto border-b border-line px-4 pt-1 pb-2",
          )}
        >
          {shown.map(({ value, label, Icon, isApart }) => {
            const hasUnsaved = value !== section && unsaved.some((one) => one.section === value);
            const words = [
              ...(hasUnsaved ? ["Not saved yet"] : []),
              ...(value === "places" && hasGone ? ["A folder is gone"] : []),
            ];
            return (
              <Entry key={value} isApart={isApart} isWide={isWide}>
                <Tabs.Tab
                  value={value}
                  className="flex h-8.5 min-w-0 shrink-0 items-center gap-2.5 rounded-row px-2.5 text-left text-ui whitespace-nowrap hover:bg-hover data-active:bg-chosen [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:stroke-[1.75]"
                >
                  <Icon aria-hidden />
                  {label}
                  {words.length > 0 && (
                    <>
                      <Mark tone={hasUnsaved ? "accent" : "asks"} className="ms-auto" />
                      <span className="sr-only">{`, ${words.join(", ")}`}</span>
                    </>
                  )}
                </Tabs.Tab>
              </Entry>
            );
          })}
        </Tabs.List>
        {shown.map(({ value, label, Panel, isKept = false }) => (
          <Tabs.Panel
            key={value}
            value={value}
            keepMounted={isKept && seen.has(value)}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto outline-none"
          >
            <div
              className={cx("flex min-w-0 flex-col gap-6 pb-8", isWide ? "px-6 pt-2" : "px-4 pt-4")}
            >
              {locked && <LockedBar project={project} locked={locked} />}
              <h3 className="text-title">{label}</h3>
              <Panel />
            </div>
          </Tabs.Panel>
        ))}
      </Tabs.Root>
    </SettingsContext>
  );
}

function Entry({
  isApart = false,
  isWide,
  children,
}: {
  isApart?: boolean | undefined;
  isWide: boolean;
  children: ReactNode;
}) {
  return (
    <>
      {isApart && (
        <span
          aria-hidden
          className={cx("shrink-0 bg-line", isWide ? "mx-2.5 my-2 h-px" : "mx-1 my-2 w-px")}
        />
      )}
      {children}
    </>
  );
}

function AwayBar({ machine, words }: { machine: string; words: string }) {
  const name = useMachineName(machine);
  return <StateBar label="Not connected" words={`${name} is not connected. ${words}`} />;
}

/** Says why nothing can be changed now. */
function LockedBar({
  project,
  locked,
}: {
  project: Project;
  locked: NonNullable<Settings["locked"]>;
}) {
  const [failure, setFailure] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const { activeElement: active } = document;
    if (!active || active === document.body) button.current?.focus();
  }, [locked]);
  return locked === "away" ? (
    <AwayBar
      machine={project.machine}
      words="You can read everything here, and change it once it is back."
    />
  ) : (
    <StateBar
      label="Archived project"
      words="This project is archived."
      action="Bring back"
      button={button}
      disabled={project.isBusy}
      failure={failure}
      onPress={() => {
        setFailure("");
        void archive(project, false).then(setFailure);
      }}
    />
  );
}
