import { Waypoints } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import {
  missionsOf,
  moving,
  type Session,
  type SessionSource,
  SourceProvider,
  useSource,
  useSourceState,
} from "../../sessions";
import { useIsSending } from "../../session-move";
import { MenuItem } from "../../ui/Menu";
import { AnchoredPopover } from "../../ui/Popover";
import { isMovable } from "./movable";
import { openMovedIn } from "./move-in";
import { MoveQuestion } from "./MoveQuestion";
import { type Destination, ProjectChoice } from "./ProjectChoice";

interface Place {
  getBoundingClientRect: () => DOMRect;
}

interface Target {
  session: Session;
  /** Where the list of projects opens. */
  at: Place | null;
  /** What gets the focus back when nothing was moved. */
  invoker: () => HTMLElement | null;
}

const OpenContext = createContext<((target: Target) => void) | null>(null);

/** The upper edge of an open menu, for a list that takes its place. */
function placeOf(menu: Element | null | undefined): Place | null {
  const box = menu?.getBoundingClientRect();
  if (!box) return null;
  const gap = 6;
  const edge = new DOMRect(box.x, box.y - gap, box.width, 0);
  return { getBoundingClientRect: () => edge };
}

/** Holds the way of a session into a project, which its menu begins, for everything on the page. */
export function MovesIntoProjects({
  source,
  children,
}: {
  /** The source of every computer that the page shows. */
  source: SessionSource;
  children: ReactNode;
}) {
  const [target, setTarget] = useState<Target & { key: number }>();
  const count = useRef(0);
  const open = useCallback((next: Target) => setTarget({ ...next, key: ++count.current }), []);
  const scope = useMemo(
    () => target && (source.forMachine?.(target.session.machine) ?? source),
    [source, target],
  );
  return (
    <OpenContext.Provider value={open}>
      {children}
      {target && scope && (
        <SourceProvider source={scope}>
          <Way
            key={target.key}
            target={target}
            source={source}
            onClose={() => setTarget(undefined)}
          />
        </SourceProvider>
      )}
    </OpenContext.Provider>
  );
}

function Way({
  target: { session, at, invoker },
  source,
  onClose,
}: {
  target: Target;
  source: SessionSource;
  onClose: () => void;
}) {
  const { machine } = session;
  const store = missionsOf(source, machine);
  const [into, setInto] = useState<Destination>();
  const isChosen = useRef(false);
  const returnFocus = () => invoker() ?? true;
  if (!store) return null;
  if (into)
    return (
      <MoveQuestion
        session={session}
        into={into}
        store={store}
        source={source}
        returnFocus={returnFocus}
        onClose={onClose}
        onMoved={(mission, thread) => {
          flushSync(onClose);
          openMovedIn(session, mission, thread);
        }}
      />
    );
  return (
    <AnchoredPopover
      label="Move into a project"
      anchor={() => at ?? invoker()}
      size="list"
      finalFocus={() => (isChosen.current ? false : returnFocus())}
      onClose={onClose}
    >
      <ProjectChoice
        machine={machine}
        store={store}
        onChoose={(chosen) => {
          isChosen.current = true;
          setInto(chosen);
        }}
      />
    </AnchoredPopover>
  );
}

const nothing = () => () => {};

/** Moves a session into a project. It is not there for a session that cannot become a thread. */
export function IntoProjectItem({
  session,
  invoker,
  busy,
}: {
  session: Session;
  invoker: Target["invoker"];
  busy: boolean;
}) {
  const open = useContext(OpenContext);
  const store = missionsOf(useSource(), session.machine);
  const read = () => store?.missions();
  const snapshot = useSyncExternalStore(store?.subscribe ?? nothing, read, read);
  const rows = useSourceState()?.sessions;
  const isSending = useIsSending(session.id);
  if (!open || !snapshot?.movesSessions || !isMovable(rows, session)) return null;
  return (
    <MenuItem
      icon={<Waypoints />}
      disabled={busy || moving(session) || isSending || snapshot.connection === undefined}
      onClick={({ currentTarget }: MouseEvent<HTMLElement>) =>
        open({ session, at: placeOf(currentTarget.closest('[role="menu"]')), invoker })
      }
    >
      Move into a project…
    </MenuItem>
  );
}
