import { X } from "lucide-react";
import { Fragment, useSyncExternalStore, type ReactNode } from "react";
import { focusComposer } from "../composer";
import { openThread, type Session } from "../sessions";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { useCall } from "./act";
import { usePutAway, putAway } from "./put-away";
import { Failure } from "./rows";
import { isAway, isPausedProject, sessionOf, type ThreadDesk, useOnStore } from "./thread-desk";
import { works } from "./threads";

const namedThreads = 3;

const threads = (count: number) => (count === 1 ? "1 thread" : `${count} threads`);

/** What a pause left over, above the message box of the chat with the coordinator. */
export function PauseLines({ desk, session }: { desk: ThreadDesk; session: Session }) {
  const data = useOnStore(desk, ({ store, mission }) => store.snapshot().rows.get(mission)?.data);
  const isPaused = useOnStore(desk, isPausedProject);
  if (!data || isPaused || data.archivedAt !== null) return null;
  const { cutOff = [], newsWaiting = 0 } = data;
  return (
    <>
      {cutOff.length > 0 && (
        <CutOffLine desk={desk} chat={session.id} cutOff={cutOff} coordinator={data.session} />
      )}
      {newsWaiting > 0 && !works(session) && (
        <NewsLine desk={desk} chat={session.id} count={newsWaiting} />
      )}
    </>
  );
}

function CutOffLine({
  desk,
  chat,
  cutOff,
  coordinator,
}: {
  desk: ThreadDesk;
  chat: string;
  cutOff: readonly string[];
  coordinator: string | null;
}) {
  const { board, machine, mission, project, store } = desk;
  const all = useSyncExternalStore(board.subscribe, board.threads, board.threads);
  const away = usePutAway(project);
  const { busy, failure, call } = useCall(store);
  const isOff = useOnStore(desk, isAway) ?? false;
  const stopped = all.filter(({ session }) => session !== null && cutOff.includes(session));
  async function letGoOn() {
    if (await call("missions.goOn", { id: mission, sessions: [...cutOff] })) focusComposer(chat);
  }
  const activity = Object.fromEntries(
    cutOff.map((id) => {
      const thread = stopped.find(({ session }) => session === id);
      return [id, (thread && sessionOf(desk, thread.id)?.lastActivity) ?? 0];
    }),
  );
  if (away && cutOff.every((id) => away[id] !== undefined && activity[id]! <= away[id]))
    return null;
  const isCoordinator = coordinator !== null && cutOff.includes(coordinator);
  const count = cutOff.length - Number(isCoordinator);
  const named = stopped.slice(0, namedThreads);
  const more = count - named.length;
  const what = [count > 0 && threads(count), isCoordinator && "the coordinator"]
    .filter(Boolean)
    .join(" and ");
  return (
    <Line
      label="Stopped by the pause"
      failure={failure}
      buttons={
        <>
          <Button
            size="small"
            disabled={busy || isOff}
            focusableWhenDisabled
            onClick={() => void letGoOn()}
          >
            Let them go on
          </Button>
          <IconButton
            label="Put this line away"
            icon={<X />}
            onClick={() => {
              putAway(project, activity);
              focusComposer(chat);
            }}
          />
        </>
      }
    >
      The pause stopped {what}
      {named.length > 0 ? ": " : "."}
      {named.map(({ id, title }, index) => (
        <Fragment key={id}>
          {index > 0 && (more === 0 && index === named.length - 1 ? " and " : ", ")}
          <button
            type="button"
            className="max-w-full text-left text-primary wrap-anywhere underline decoration-line-strong underline-offset-2 hover:decoration-current"
            onClick={() => openThread(machine, mission, id)}
          >
            {title}
          </button>
        </Fragment>
      ))}
      {named.length > 0 && more > 0 && ` and ${more} more`}
    </Line>
  );
}

function NewsLine({ desk, chat, count }: { desk: ThreadDesk; chat: string; count: number }) {
  const { busy, failure, call } = useCall(desk.store);
  const isOff = useOnStore(desk, isAway) ?? false;
  async function tell() {
    if (await call("missions.tellNews", { id: desk.mission })) focusComposer(chat);
  }
  return (
    <Line
      label="Reports that wait"
      failure={failure}
      buttons={
        <Button
          size="small"
          disabled={busy || isOff}
          focusableWhenDisabled
          onClick={() => void tell()}
        >
          Go on
        </Button>
      }
    >
      {count === 1
        ? "1 report waits for the coordinator."
        : `${count} reports wait for the coordinator.`}
    </Line>
  );
}

function Line({
  label,
  failure,
  buttons,
  children,
}: {
  label: string;
  failure: string;
  buttons: ReactNode;
  children: ReactNode;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex min-w-0 flex-col gap-1 rounded-sheet border border-line-strong bg-fill py-2 pr-2.5 pl-4 text-muted"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <p className="min-w-0 flex-1 basis-48 wrap-anywhere">{children}</p>
        <span className="flex shrink-0 items-center gap-1">{buttons}</span>
      </div>
      <Failure>{failure}</Failure>
    </div>
  );
}
