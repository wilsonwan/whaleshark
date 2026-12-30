import { sessionMoveFeature } from "@whaleshark/protocol";
import { IconButton } from "../ui/IconButton";
import { MonitorUp, X } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
} from "react";
import {
  draftFor,
  moveDraft,
  newSessionKey,
  messageReturnListeners,
  savedPlaces,
} from "../composer";
import {
  useSource,
  useSourceState,
  type SessionSource,
  moving,
  type Session,
  openSession,
  shownAs,
  hasFeature,
  ready,
} from "../sessions";
import { Button } from "../ui/Button";
import { MenuItem } from "../ui/Menu";
import { MoveDialog, moveSize, type MoveChoices } from "./MoveDialog";
import { moveTarget, otherMachines } from "./move";

interface Target {
  initial?: MoveChoices;
  id: string;
  focus: () => HTMLElement | null;
}
const Moves = createContext<{
  open: (target: Target) => void;
  attempts: ReadonlyMap<string, string>;
  choices: ReadonlyMap<string, MoveChoices>;
  hidden: ReadonlyMap<string, Session["move"]>;
  dismiss: (session: Session) => void;
} | null>(null);

function followMoves(source: SessionSource, starting: ReadonlySet<string>) {
  const completed = new Map<string, string>();
  const pending = new Map<string, { row: Session; follow: boolean }>();
  let connected = new Set<string>();
  const references = new Map<string, () => void>();
  function lookup(id: string) {
    if (!references.has(id)) references.set(id, source.showReference(id));
  }
  const watch = () => {
    const state = source.getState();
    if (!state) {
      connected.clear();
      return;
    }
    const online = state.machines
      .filter((m) => ready(m.connection) && hasFeature(m.connection, sessionMoveFeature))
      .map((m) => m.id);
    const joined = online.filter((id) => !connected.has(id));
    connected = new Set(online);
    for (const row of state.sessions) {
      references.get(row.id)?.();
      references.delete(row.id);
      if (row.archivedAt === null || row.move?.step !== "done") {
        if (moving(row) || starting.has(row.id)) pending.set(row.id, { row, follow: true });
        else pending.delete(row.id);
        continue;
      }
      const key = row.move.computer + "/" + row.move.session;
      const waiting = pending.get(row.id);
      if (completed.get(row.id) === key && !waiting) continue;
      completed.set(row.id, key);
      if (waiting) waiting.row = row;
      else {
        const { text, excerpts, chips, returnedOnArchive } = draftFor(row.id, row.machine).read();
        if (text || excerpts.length || returnedOnArchive || chips.some((chip) => chip.paste))
          pending.set(row.id, { row, follow: false });
      }
    }
    for (const { row, follow } of pending.values()) {
      if (row.move?.step !== "done") continue;
      let next: Session | undefined = row;
      const seen = new Set<string>();
      while (next?.move?.step === "done" && next.archivedAt !== null) {
        if (seen.has(next.id)) break;
        seen.add(next.id);
        const target = moveTarget(state, next.move.computer, next.move.session);
        if (!target) break;
        next = state.sessions.find((s) => s.id === target.id);
        if (!next) lookup(target.id);
      }
      if (!next || (next.archivedAt !== null && next.move?.step === "done")) continue;
      pending.delete(row.id);
      moveDraft(draftFor(row.id, row.machine), draftFor(next.id, next.machine), next.project);
      if (!follow) continue;
      const shown = shownAs(source, row.id);
      if (shown === "page" || shown === "thread") openSession(source, next);
    }
    if (joined.length) {
      for (const { session, machine } of savedPlaces())
        if (
          session !== newSessionKey &&
          joined.includes(machine) &&
          !state.sessions.some((row) => row.id === session)
        )
          lookup(session);
    }
  };
  function returned(session: string) {
    completed.delete(session);
    const state = source.getState();
    if (state && !state.sessions.some((row) => row.id === session)) lookup(session);
    else watch();
  }
  messageReturnListeners.add(returned);
  const stop = source.subscribe(watch);
  watch();
  return () => {
    stop();
    messageReturnListeners.delete(returned);
    for (const release of references.values()) release();
  };
}

export function MoveDialogs({ children, source }: { children: ReactNode; source: SessionSource }) {
  const state = useSourceState();
  const [target, open] = useState<Target>();
  const [attempts, setAttempts] = useState(new Map<string, string>());
  const [choices, setChoices] = useState(new Map<string, MoveChoices>());
  const [hidden, setHidden] = useState(new Map<string, Session["move"]>());
  const moves = useMemo(() => {
    function dismiss({ id, move }: Session) {
      setAttempts((old) => {
        const next = new Map(old);
        next.delete(id);
        return next;
      });
      if (move?.step === "failed") setHidden((old) => new Map(old).set(id, move));
    }
    return { open, attempts, choices, hidden, dismiss };
  }, [attempts, choices, hidden]);
  const starting = useRef(new Set<string>());
  useEffect(() => followMoves(source, starting.current), [source]);
  const row = target && state?.sessions.find((s) => s.id === target.id);
  const close = () => open(undefined);
  function submit(id: string, selection: MoveChoices, run: () => Promise<string | undefined>) {
    setChoices((old) => new Map(old).set(id, selection));
    setHidden((old) => {
      const next = new Map(old);
      next.delete(id);
      return next;
    });
    starting.current.add(id);
    close();
    setAttempts((old) => new Map(old).set(id, ""));
    void run().then((error) => {
      starting.current.delete(id);
      setAttempts((old) => {
        const next = new Map(old);
        if (error) next.set(id, error);
        else next.delete(id);
        return next;
      });
    });
  }
  return (
    <Moves.Provider value={moves}>
      {children}
      {target && row && state && !moving(row) && (
        <MoveDialog
          key={row.id}
          session={row}
          state={state}
          focus={target.focus}
          close={close}
          initial={target.initial}
          submit={(selection, run) => submit(row.id, selection, run)}
        />
      )}
    </Moves.Provider>
  );
}

/** Whether the person has just sent a session to another computer, before its server says so. */
export function useIsSending() {
  const attempts = useContext(Moves)?.attempts;
  return (id: string) => attempts?.get(id) === "";
}

export function MoveItem({
  session,
  invoker,
  busy,
  enter,
}: {
  session: Session;
  invoker: Target["focus"];
  busy: boolean;
  enter: () => void;
}) {
  const moves = useContext(Moves);
  const state = useSourceState();
  const here = state?.machines.find((m) => m.id === session.machine);
  if (
    !moves ||
    !state ||
    !here ||
    !hasFeature(here.connection, sessionMoveFeature) ||
    !otherMachines(state, session).length
  )
    return null;
  return (
    <MenuItem
      icon={<MonitorUp />}
      disabled={
        busy || moving(session) || !ready(here.connection) || moves.attempts.get(session.id) === ""
      }
      onClick={() => {
        enter();
        moves.open({ id: session.id, focus: invoker });
      }}
    >
      Move to another computer…
    </MenuItem>
  );
}

export function MoveStatus({
  session,
  children,
}: {
  session: Session;
  children: (dismiss: () => void) => ReactNode;
}) {
  const { id, move } = session;
  const source = useSource();
  const moves = useContext(Moves);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  if (move?.step === "done" && session.archivedAt !== null) return null;
  const attempt = move?.step === "done" ? undefined : moves?.attempts.get(id);
  const failure =
    attempt ??
    (move?.step === "failed" && JSON.stringify(moves?.hidden.get(id)) !== JSON.stringify(move)
      ? move.message +
        (move.bytes !== undefined ? " (" + moveSize(move.bytes) + ")" : "") +
        " The session is still here."
      : undefined);
  function dismiss() {
    if (failure) moves?.dismiss(session);
  }
  async function control() {
    setBusy(true);
    const result = await (move?.step === "unknown" ? source.reclaimMove(id) : source.stopMove(id));
    setError(result.ok ? undefined : result.failure.message);
    setBusy(false);
  }
  const unknown = move?.step === "unknown";
  const status =
    move?.step === "sending"
      ? "Sending " + moveSize(move.bytes) + " of " + moveSize(move.total)
      : move?.step === "packing"
        ? "Packing"
        : "Unpacking";
  if (moving(session) || attempt === "")
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-fill-strong p-3 text-ui">
        <p role="status" className="min-w-0 flex-1 basis-52 wrap-anywhere">
          {!moving(session)
            ? "Preparing to move…"
            : unknown
              ? "We can’t tell whether the session arrived on " +
                move.name +
                ". Using it here again could leave you with two copies."
              : status + " · " + move?.name}
        </p>
        {moving(session) && (
          <Button disabled={busy} onClick={() => void control()}>
            {unknown ? "Use it here again" : "Stop"}
          </Button>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    );
  return (
    <>
      {failure && (
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-card bg-fill-strong p-3 text-ui">
          <p role="alert" className="min-w-0 flex-1 basis-52 wrap-anywhere">
            {failure}
          </p>
          <Button
            onClick={(event) => {
              const button = event.currentTarget;
              const previous = moves?.choices.get(id);
              const mismatch = failure.startsWith("The folder there is another repository.");
              const initial =
                previous ??
                (move?.step === "failed" ? { computer: move.computer, code: true } : undefined);
              moves?.open({
                id,
                focus: () => button,
                initial: mismatch && initial ? { ...initial, code: false } : initial,
              });
            }}
          >
            Try again
          </Button>
          <IconButton label="Dismiss move notice" icon={<X />} onClick={dismiss} />
        </div>
      )}
      {children(dismiss)}
    </>
  );
}
