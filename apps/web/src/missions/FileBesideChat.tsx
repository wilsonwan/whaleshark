import type { MissionLibraryEntry } from "@whaleshark/protocol";
import { FileText, MessageSquare, PanelRightClose, PanelRightOpen } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { cancelRecordingIn } from "../composer";
import { type MissionPlace, subscribeHistory } from "../history";
import { subscribeWayToProject, useFullScreenDialog, useLayout } from "../layout";
import {
  placeVisit,
  projectKey,
  threadSession,
  useSessionReference,
  useSource,
  type Session,
} from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { DialogCloseButton, DialogFrame } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { noteReturnedFocus } from "../ui/returned-focus";
import { ArchivedBar } from "./ArchivedBar";
import { ChatBesideFile, type Choice } from "./ChatBesideFile";
import { closeFile, type OpenedFile, useOpenedFile } from "./file-window";
import { FileLook } from "./FileLook";
import { useChatBesideFile } from "./files-view";
import { useLibrary } from "./library-store";
import { nameOf } from "./library-view";
import { tintOf } from "./looks";
import { useOpenedSettings } from "./settings/open";
import type { DrawThread } from "./ThreadPane";
import { type ShownMission, useMission, useSessionsOf } from "./use";
import { isPaused } from "./words";

/** Below this window width, in pixels, the file and its conversation take turns. */
export const bothSidesFrom = 720;

type Thread = NonNullable<MissionLibraryEntry["thread"]>;

interface Draws {
  chat: DrawThread;
  thread: DrawThread;
}

/** The file of a project that is open, large over the page, with the conversation it came from. */
export function FileBesideChat({ view, ...draws }: { view: MissionPlace } & Draws) {
  const opened = useOpenedFile(projectKey(view));
  const shown = useMission(view.id);
  useEffect(() => closeFile, []);
  if (!opened || !shown) return null;
  return (
    <FileWindow
      key={opened.entry.id}
      opened={opened}
      machine={view.machine}
      shown={shown}
      draws={draws}
    />
  );
}

function useCloseWhenLeaving() {
  const isLeft = useRef(false);
  useLayoutEffect(() => {
    const leave = () => {
      isLeft.current = true;
      closeFile();
    };
    const visit = placeVisit();
    const stops = [
      subscribeHistory(() => {
        if (placeVisit() !== visit) leave();
      }),
      subscribeWayToProject(() => flushSync(leave)),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, []);
  return isLeft;
}

function useIsLookedUpOnServer(session: string | undefined) {
  const source = useSource();
  const [lookedUp, setLookedUp] = useState<string>();
  useEffect(() => {
    if (session === undefined) return;
    return source.showReference(session, () => setLookedUp(session));
  }, [source, session]);
  return session !== undefined && lookedUp === session;
}

function replacementOf(
  { id, path, removedAt }: MissionLibraryEntry,
  entries: readonly MissionLibraryEntry[] | undefined,
): MissionLibraryEntry | "removed" | undefined {
  if (removedAt !== null || !entries || entries.some((one) => one.id === id)) return undefined;
  return entries.find((one) => one.path === path && one.kind === "file") ?? "removed";
}

const toggles = () => document.querySelectorAll<HTMLElement>('[data-toggle="project"]');

const seenRowOrToggle = (row: HTMLElement | null) =>
  [row, ...toggles()].find((element) => element && !element.closest("[inert]")) ?? true;

function closeOnlyWhatIsInFront(event: KeyboardEvent) {
  if (event.key !== "Escape") return;
  if (!event.defaultPrevented && !cancelRecordingIn(event.currentTarget)) return;
  event.preventDefault();
  event.stopPropagation();
}

function FileWindow({
  opened,
  machine,
  shown: { store, row, detail, offline },
  draws,
}: {
  opened: OpenedFile;
  machine: string;
  shown: ShownMission;
  draws: Draws;
}) {
  const { id, data } = row;
  const source = useSource();
  const sessions = useSessionsOf(machine);
  const { list } = useLibrary(store, id);
  const isOnTop = useFullScreenDialog();
  const isUnderSettings = useOpenedSettings() !== undefined;
  const isLeft = useCloseWhenLeaving();
  const isNarrow = useLayout().window.width < bothSidesFrom;
  const { isShown, show } = useChatBesideFile();
  const [isOnChat, setOnChat] = useState(false);
  const hasChat = isNarrow ? isOnChat : isShown;
  const isOnlyChat = isNarrow && isOnChat;

  const [entry, setEntry] = useState(opened.entry);
  const [unavailable, setUnavailable] = useState<string>();
  const sessionOf = ({ id: thread }: Thread) =>
    threadSession(source, { kind: "mission", machine, id, thread });
  const isAvailable = (one: Thread | null) =>
    one !== null && one.id !== unavailable && sessionOf(one) !== undefined;
  const [thread, setThread] = useState(() => (isAvailable(entry.thread) ? entry.thread : null));
  const ofThread = thread ? sessionOf(thread) : undefined;
  const isLookedUp = useIsLookedUpOnServer(ofThread);
  const isMissing = isLookedUp && !sessions.all.some((one) => one.id === ofThread);
  if (thread && (ofThread === undefined || isMissing)) {
    setUnavailable(thread.id);
    setThread(null);
  }
  const ofChat = data.session === null ? null : sessions.whole(data.session);
  useSessionReference(ofChat);
  const wanted = thread ? ofThread : ofChat;
  const session = sessions.all.find((one) => one.id === wanted);

  const titled = (one: Thread): Thread => ({
    id: one.id,
    title: detail?.parts.find((part) => part.id === one.id)?.title ?? one.title,
  });
  const maker = isAvailable(entry.thread) ? entry.thread : null;
  const threads = maker && maker.id !== thread?.id ? [thread, maker] : [thread];
  const choices = [...threads.filter((one) => one !== null).map(titled), null].map(
    (one): Choice => ({
      thread: one,
      isShown: one?.id === thread?.id,
      choose: () => setThread(one),
    }),
  );

  const popup = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLElement>(null);
  const chat = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const wayBack = useRef<HTMLButtonElement>(null);
  const hadChat = useRef(hasChat);
  useLayoutEffect(() => {
    if (hadChat.current === hasChat) return;
    hadChat.current = hasChat;
    const active = document.activeElement;
    const isLost =
      !active || active === document.body || active === popup.current || active.closest("[inert]");
    const button = (isOnlyChat ? wayBack : toggle).current;
    if (!isLost || !button) return;
    noteReturnedFocus(button);
    button.focus();
  }, [hasChat, isOnlyChat]);

  const media = useMemo(() => ({ mission: id, file: entry.id }), [id, entry.id]);
  const newer = replacementOf(entry, list?.entries);
  const openNewer = (next: MissionLibraryEntry) => {
    const isInChat = !isOnlyChat && chat.current?.contains(document.activeElement);
    flushSync(() => {
      setEntry(next);
      if (isOnlyChat) setOnChat(false);
    });
    if (!isInChat) file.current?.focus();
  };
  const notice = newer && (
    <div className="flex flex-wrap items-center gap-2 px-4 pb-2 text-small">
      {newer === "removed" ? "This file was removed." : "This file was replaced by a newer one."}
      {newer !== "removed" && (
        <Button
          size="small"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => openNewer(newer)}
        >
          Open the new one
        </Button>
      )}
    </div>
  );

  const isArchived = data.archivedAt !== null;
  const own = thread ? ofThread : undefined;
  const archived = useMemo(
    () => (isArchived ? <ArchivedBar machine={machine} id={id} session={own} /> : undefined),
    [isArchived, machine, id, own],
  );
  const words = offline
    ? "Disconnected."
    : thread
      ? "Loading the thread…"
      : data.session === null
        ? "The coordinator has not started yet."
        : "Loading the chat…";
  const draw = (one: Session) => (thread ? draws.thread : draws.chat)(one, isOnTop, archived);
  return (
    <DialogFrame
      open
      onOpenChange={(open) => !open && !isUnderSettings && closeFile()}
      ref={popup}
      initialFocus={file}
      finalFocus={() => !isLeft.current && seenRowOrToggle(opened.opener(entry.id))}
      className="inset-4 overflow-hidden"
    >
      <div className="relative flex min-h-0 flex-1" onKeyDown={closeOnlyWhatIsInFront}>
        <section
          ref={file}
          aria-label="File"
          tabIndex={-1}
          inert={isOnlyChat}
          className={cx(
            "flex min-w-0 flex-1 flex-col outline-none",
            isOnlyChat && "invisible absolute inset-0",
          )}
          onFocusCapture={() => setOnChat(false)}
        >
          <FileLook
            key={entry.id}
            source={source}
            media={media}
            path={entry.path}
            entry={entry}
            notice={!isOnlyChat && notice}
          >
            <IconButton
              ref={toggle}
              label={isShown && !isNarrow ? "Hide the chat" : "Show the chat"}
              icon={
                isNarrow ? <MessageSquare /> : isShown ? <PanelRightClose /> : <PanelRightOpen />
              }
              onClick={() => (isNarrow ? setOnChat(true) : show(!isShown))}
            />
            {!hasChat && <DialogCloseButton />}
          </FileLook>
        </section>
        {hasChat && (
          <ChatBesideFile
            ref={chat}
            choices={choices}
            session={session}
            words={words}
            hasBox={!isArchived && !isPaused(data)}
            tint={tintOf(data.color)}
            notice={isOnlyChat && notice}
            buttons={
              <>
                {isNarrow && (
                  <IconButton
                    ref={wayBack}
                    label="Show the file"
                    icon={<FileText />}
                    onClick={() => setOnChat(false)}
                  />
                )}
                <DialogCloseButton />
              </>
            }
            className={
              isNarrow
                ? "min-w-0 flex-1"
                : "w-[36vw] max-w-120 min-w-80 shrink-0 border-l border-line"
            }
            onFocus={() => setOnChat(true)}
          >
            {draw}
          </ChatBesideFile>
        )}
      </div>
      <p role="status" className="sr-only">
        {newer &&
          `${nameOf(entry.path)} was ${newer === "removed" ? newer : "replaced by a newer one"}.`}
      </p>
    </DialogFrame>
  );
}
