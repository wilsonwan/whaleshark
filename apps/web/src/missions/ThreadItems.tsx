import {
  AppWindow,
  ArrowDown,
  ArrowUp,
  Check,
  History,
  LogOut,
  Mail,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  RotateCcw,
  WandSparkles,
} from "lucide-react";
import { commandById } from "../commands";
import {
  type Session,
  sessionTitle,
  sinceText,
  useMinuteClock,
  useNameWriter,
  useSourceState,
} from "../sessions";
import { MenuItem, MenuSeparator, MenuSubmenu } from "../ui/Menu";
import { canTakeOut, takeOut, wasMovedIn } from "./take-out";
import { markUnread, openPage, pin, reopen, resolve, suggest, type ActPlace } from "./thread-acts";
import {
  canEdit,
  canName,
  isArchivedProject,
  isAway,
  membersOf,
  type ThreadDesk,
  useOnDesk,
  useOnStore,
  useThreadOf,
  wholeId,
} from "./thread-desk";
import { goToNeighbour, hasNeighbour } from "./thread-steps";
import { holdOf, holdWords, type Thread } from "./threads";

const busyNow = "Something is done with this thread now.";

interface ItemsProps {
  desk: ThreadDesk;
  id: string;
  at: "row" | "open";
  /** What has the focus once the menu closed. */
  from: () => Element | null;
  /** Called by an entry that puts the focus somewhere itself. */
  onLeave: () => void;
  onRename: () => void;
}

/** What a person can do with a thread, in the menu of its row and of the open thread. */
export function ThreadItems(props: ItemsProps) {
  const { desk, id, at, onLeave } = props;
  const { thread, session } = useThreadOf(desk, id);
  const isArchived = useOnStore(desk, isArchivedProject);
  const isRow = at === "row";
  const opens = thread?.session ? wholeId(desk, thread.session) : undefined;
  const isLive = !!thread && !!session && thread.state !== "archived" && !isArchived;
  return (
    <>
      {!isRow && isLive && <Steps {...props} />}
      <MenuItem
        icon={<AppWindow />}
        letter={isRow ? "O" : undefined}
        disabled={!opens}
        onClick={() => {
          onLeave();
          if (opens) openPage(desk, opens);
        }}
      >
        Open as a page
      </MenuItem>
      {isLive ? (
        <LiveItems {...props} thread={thread} session={session} />
      ) : (
        <EarlierSessions {...props} shown={opens} />
      )}
    </>
  );
}

function Steps({ desk, id, onLeave }: ItemsProps) {
  const isOff = useOnStore(desk, isAway) ?? true;
  return ([-1, 1] as const).map((step) => (
    <MenuItem
      key={step}
      icon={step < 0 ? <ArrowUp /> : <ArrowDown />}
      hint={commandById(step < 0 ? "thread.previous" : "thread.next").shortcut}
      disabled={isOff || !hasNeighbour(desk, id, step)}
      onClick={() => {
        onLeave();
        goToNeighbour(desk, id, step);
      }}
    >
      {step < 0 ? "Previous thread" : "Next thread"}
    </MenuItem>
  ));
}

function LiveItems({
  thread,
  session,
  ...props
}: ItemsProps & { thread: Thread; session: Session }) {
  const { desk, id, at, onLeave, onRename } = props;
  const letter = (key: string) => (at === "row" ? key : undefined);
  const isBusy = useOnDesk(desk, ({ busy }) => busy.has(id)) ?? false;
  const isOff = useOnStore(desk, isAway) ?? true;
  const off = isBusy || isOff;
  const canWrite = useNameWriter(desk.source, session);
  const namesThreads = useOnStore(desk, canName);
  const isPinned = session.pinnedAt !== null;
  return (
    <>
      {at === "row" && (
        <MenuItem
          icon={thread.unread ? <MailOpen /> : <Mail />}
          letter="U"
          disabled={off}
          onClick={() => void markUnread(desk, session, id, !thread.unread)}
        >
          {thread.unread ? "Mark as read" : "Mark as unread"}
        </MenuItem>
      )}
      {namesThreads && (
        <>
          <MenuSeparator />
          <MenuItem
            icon={<Pencil />}
            letter={letter("R")}
            disabled={off}
            onClick={() => {
              onLeave();
              onRename();
            }}
          >
            Rename
          </MenuItem>
          {canWrite && (
            <MenuItem
              icon={<WandSparkles />}
              disabled={off}
              onClick={() => void suggest(desk, session, id)}
            >
              Suggest a new name
            </MenuItem>
          )}
        </>
      )}
      {thread.state !== "resolved" && (
        <MenuItem
          icon={isPinned ? <PinOff /> : <Pin />}
          letter={letter("P")}
          disabled={off}
          onClick={() => void pin(desk, session, id, !isPinned)}
        >
          {isPinned ? "Unpin" : "Pin"}
        </MenuItem>
      )}
      <TakeOutItem {...props} />
      <EarlierSessions {...props} shown={session.id} />
      {canEdit(desk, thread) && (
        <>
          <MenuSeparator />
          <ResolveItem {...props} thread={thread} />
        </>
      )}
    </>
  );
}

/** Takes the thread out of the project, when the person moved it in. */
export function TakeOutItem({
  desk,
  id,
  at,
  from,
}: {
  desk: ThreadDesk;
  id: string;
  at: ActPlace;
  from: () => Element | null;
}) {
  const isBusy = useOnDesk(desk, ({ busy }) => busy.has(id)) ?? false;
  const isOff = useOnStore(desk, isAway) ?? true;
  const isThere = useOnStore(desk, canTakeOut);
  const canLeave = useOnStore(desk, (one) => wasMovedIn(one, id));
  if (!isThere) return null;
  return (
    <MenuItem
      icon={<LogOut />}
      disabled={isBusy || isOff}
      refusal={canLeave ? undefined : "It began in this project and stays in it."}
      onClick={() => void takeOut(desk, id, at, from())}
    >
      Take out of the project
    </MenuItem>
  );
}

/** Resolves a thread or opens it again. It says why that cannot be done now. */
export function ResolveItem({
  desk,
  id,
  at,
  from,
  thread,
}: {
  desk: ThreadDesk;
  id: string;
  at: ActPlace;
  from: () => Element | null;
  thread: Thread;
}) {
  const isBusy = useOnDesk(desk, ({ busy }) => busy.has(id)) ?? false;
  const letter = at === "row" ? "A" : undefined;
  const hint = at === "row" ? undefined : commandById("thread.resolve").shortcut;
  const isOff = useOnStore(desk, isAway) ?? true;
  const off = isBusy || isOff;
  useSourceState();
  if (thread.state === "resolved")
    return (
      <MenuItem
        icon={<RotateCcw />}
        letter={letter}
        hint={hint}
        disabled={off}
        onClick={() => void reopen(desk, id, at, from())}
      >
        Open again
      </MenuItem>
    );
  const hold = off ? undefined : holdOf(membersOf(desk, id));
  return (
    <MenuItem
      icon={<Check />}
      letter={letter}
      hint={hint}
      disabled={off || hold !== undefined}
      detail={isBusy ? busyNow : hold && holdWords[hold]}
      onClick={() => void resolve(desk, id, at, from())}
    >
      Resolve
    </MenuItem>
  );
}

function EarlierSessions({ desk, id, shown, onLeave }: ItemsProps & { shown: string | undefined }) {
  const now = useMinuteClock();
  const isOff = useOnStore(desk, isAway) ?? true;
  const { machine, mission } = desk;
  const earlier = (useSourceState()?.sessions ?? [])
    .filter(
      (row) =>
        row.machine === machine &&
        row.mission?.id === mission &&
        row.mission.part === id &&
        row.parent == null &&
        row.id !== shown,
    )
    .sort((a, b) => b.created - a.created);
  if (!earlier.length) return null;
  return (
    <MenuSubmenu label="Earlier sessions" icon={<History />} disabled={isOff}>
      {earlier.map((session) => (
        <MenuItem
          key={session.id}
          end={sinceText(session.lastActivity, now)}
          onClick={() => {
            onLeave();
            openPage(desk, session.id);
          }}
        >
          {sessionTitle(session)}
        </MenuItem>
      ))}
    </MenuSubmenu>
  );
}
