import {
  sessionsGoOnFeature,
  errorCode,
  runningBackground,
  type SessionBackground,
} from "@whaleshark/protocol";
import { LoaderCircle } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  inSentence,
  type MachineSummary,
  type UpdateStage,
  useMachineName,
  useMachines,
} from "../machines";
import { ready, useConnection, useSource, useSourceState } from "../sessions";
import { Button, type ButtonVariant } from "../ui/Button";
import { cx } from "../ui/classes";
import { Dialog, DialogClose } from "../ui/Dialog";
import { useDesktop } from "./setup-context";

const mostNames = 3;
const waitingText = "Waits for work to finish";
const quietText = "Waits for a quiet moment";

/** Where the update of the server of a computer stands. Undefined when there is none to do. */
export function useUpdateStage(id: string | null | undefined): UpdateStage | undefined {
  const { setup } = useDesktop();
  const { machines } = useMachines();
  return setup && machines.find((machine) => machine.id === id)?.update;
}

interface Working {
  title: string;
  state: "working" | "needs-you" | "background";
  background: readonly SessionBackground[];
}

function useWorking(id: string): Working[] {
  const sessions = useSourceState()?.sessions ?? [];
  return sessions.flatMap(({ machine, archivedAt, state, title, ...session }): Working[] => {
    if (machine !== id || archivedAt !== null) return [];
    const background = runningBackground(session);
    if (state === "working" || state === "needs-you") return [{ title, state, background }];
    return background.length ? [{ title, state: "background", background }] : [];
  });
}

const kindNames: Partial<Record<string, readonly [one: string, more: string]>> = {
  subagent: ["a subagent", "subagents"],
  command: ["a command", "commands"],
};

/** What runs in the background of one session, such as `2 subagents in “Paint the fence”`. */
function inBackground({ title, background }: Working) {
  const kinds = new Set(background.map(({ kind }) => kind));
  const [one, more] = (kinds.size === 1 && kindNames[background[0]!.kind]) || [
    "background work",
    "background tasks",
  ];
  return `${background.length === 1 ? one : `${background.length} ${more}`} in “${title}”`;
}

export function waitingWords(working: readonly Working[]) {
  const needYou = working.filter(({ state }) => state === "needs-you");
  if (needYou.length === 1) return `“${needYou[0]!.title}” needs you`;
  if (needYou.length > 1) return `${needYou.length} sessions need you`;
  const count = working.filter(({ state }) => state === "working").length;
  if (count) return `Waits for ${count} ${count === 1 ? "agent" : "agents"} to finish`;
  if (!working.length) return waitingText;
  return working.length === 1
    ? `Waits for ${inBackground(working[0]!)}`
    : `Waits for background work in ${working.length} sessions`;
}

export function whatStops(computer: string, working: readonly Working[] = []) {
  const [first] = working;
  if (!first) return `This stops what runs on ${computer} now, such as a command in a terminal.`;
  if (working.length === 1 && first.state === "background")
    return `This stops ${inBackground(first)} on ${computer}.`;
  const sessions = working.map(({ title }) => title);
  const all = sessions.slice(0, mostNames).map((title) => `“${title}”`);
  if (sessions.length > all.length) all.push(`${sessions.length - all.length} more`);
  const list = all.length === 1 ? all[0]! : `${all.slice(0, -1).join(", ")} and ${all.at(-1)}`;
  return `This stops the work in ${list} on ${computer}.`;
}

function AskToStop({
  text,
  close,
  update,
}: {
  text: string;
  close: () => void;
  update: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      title="Update now?"
      initialFocus={cancel}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      footer={
        <>
          <DialogClose>
            <Button ref={cancel}>Cancel</Button>
          </DialogClose>
          <Button
            variant="primary"
            onClick={() => {
              close();
              update();
            }}
          >
            Update now
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">{text}</p>
    </Dialog>
  );
}

/** The one press for an older server, and for one whose update did not work. */
export function UpdateButton({ id, variant }: { id: string; variant?: ButtonVariant }) {
  const { setup } = useDesktop();
  const stage = useUpdateStage(id);
  const name = inSentence(useMachineName(id));
  const [asking, setAsking] = useState(false);
  const again = stage?.state === "failed" || (stage?.state === "waiting" && stage.problem);
  if (!setup || !stage || (stage.state !== "older" && !again)) return null;
  return (
    <>
      <Button
        variant={variant}
        aria-label={`${again ? "Try again to update" : "Update"} the server on ${name}`}
        onClick={() => ("asks" in stage && stage.asks ? setAsking(true) : void setup.update(id))}
      >
        {again ? "Try again" : "Update"}
      </Button>
      {asking ? (
        <AskToStop
          text={`The app cannot tell whether something runs on ${name}. Updating stops what runs there.`}
          close={() => setAsking(false)}
          update={() => void setup.update(id, "now")}
        />
      ) : null}
    </>
  );
}

function WaitingActions({
  id,
  hurries,
  updateId,
}: {
  id: string;
  hurries: boolean;
  updateId?: string;
}) {
  const state = useMachines().machines.find((machine) => machine.id === id)?.state;
  const resumable = state?.state === "connected" && state.features.includes(sessionsGoOnFeature);
  const { setup } = useDesktop();
  const name = inSentence(useMachineName(id));
  const working = useWorking(id);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  if (!setup) return null;
  const act = async (change: "hurryUpdate" | "cancelUpdate") => {
    setProblem(undefined);
    const reply = await setup[change](id, updateId);
    if (!reply.ok) setProblem(reply.message);
  };
  const hurry = async () => {
    if ((await setup.updateStops(id)) === false) await act("hurryUpdate");
    else setAsking(true);
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {hurries || resumable ? <Button onClick={() => void hurry()}>Update now</Button> : null}
        <Button onClick={() => void act("cancelUpdate")}>Cancel</Button>
      </div>
      {problem ? (
        <p role="alert" className="text-error wrap-anywhere">
          {problem}
        </p>
      ) : null}
      {asking ? (
        <AskToStop
          text={whatStops(name, working)}
          close={() => setAsking(false)}
          update={() => void act("hurryUpdate")}
        />
      ) : null}
    </>
  );
}

function wordsOf(stage: UpdateStage, working: readonly Working[]) {
  switch (stage.state) {
    case "older":
      return "The server is older";
    case "waiting":
      return stage.automatic && !working.length && !stage.busy ? quietText : waitingWords(working);
    case "updating":
      if (stage.phase === "preparing") return "Getting ready…";
      if (stage.phase === "restarting") return "Starting again…";
      return "Installing…";
    case "failed":
      return "The update did not work";
  }
}

/** What goes on with the update, and what can be done while it waits. */
export function UpdateState({
  id,
  brief = false,
  saysOlder = true,
}: {
  id: string;
  /** Leaves out why the update did not work. */
  brief?: boolean;
  saysOlder?: boolean;
}) {
  const stage = useUpdateStage(id);
  const working = useWorking(id);
  if (!stage) return null;
  const says = saysOlder || stage.state !== "older";
  return (
    <>
      {says ? (
        <p role="status" className="flex items-center gap-2 wrap-anywhere">
          {stage.state === "updating" ? (
            <LoaderCircle
              aria-hidden
              className="size-3.5 shrink-0 text-muted motion-safe:animate-spin"
            />
          ) : null}
          <span className="min-w-0">{wordsOf(stage, working)}</span>
        </p>
      ) : null}
      {"keepOpen" in stage && stage.keepOpen ? (
        <p className="text-muted">Keep the app open.</p>
      ) : null}
      {(stage.state === "failed" && !brief) || (stage.state === "waiting" && stage.problem) ? (
        <p className="whitespace-pre-line text-error wrap-anywhere">{stage.problem}</p>
      ) : null}
      {stage.state === "waiting" ? (
        <WaitingActions
          key={stage.updateId}
          updateId={stage.updateId}
          id={id}
          hurries={!(stage.keepOpen && stage.busy)}
        />
      ) : null}
    </>
  );
}

/** Calls `updated` once a server that was older answers as a new one. */
function useUpdated(id: string, updated: (() => void) | undefined) {
  const stage = useUpdateStage(id);
  const own = useConnection();
  const status = useSourceState()?.machines.find((row) => row.id === id)?.connection ?? own;
  const wasOlder = useRef(false);
  const latest = useRef(updated);
  latest.current = updated;
  const isNew = !stage && ready(status);
  useEffect(() => {
    if (stage) wasOlder.current = true;
    else if (isNew && wasOlder.current) {
      wasOlder.current = false;
      latest.current?.();
    }
  }, [stage, isNew]);
}

interface HereProps {
  /** The computer with the older server. The one of the page when left out. */
  machine?: string | null;
  className?: string;
  /** Called once the new server answers, for a page that does not read again by itself then. */
  updated?: () => void;
}

/** The computer that the page is about. */
function useHere(machine: string | null | undefined) {
  const source = useSource();
  const connection = useConnection();
  const own = connection.source === "server" ? connection.state.machine : null;
  return machine ?? source.machineId ?? own ?? "";
}

/**
  Stands where a page can only say that the server is too old for it: the update itself, or nothing
  while this app has no newer server.
*/
export function UpdateHere({ machine, className, updated }: HereProps) {
  const id = useHere(machine);
  const stage = useUpdateStage(id);
  useUpdated(id, updated);
  if (!stage) return null;
  return (
    <div className={cx("flex flex-col items-start gap-1.5 text-small", className)}>
      <UpdateState id={id} saysOlder={false} />
      <UpdateButton id={id} />
    </div>
  );
}

/** Says for what a server is too old, with the update beside it. */
export function TooOld({ children, className, ...here }: HereProps & { children: ReactNode }) {
  return (
    <div className={cx("flex flex-wrap items-center gap-x-3 gap-y-1.5", className)}>
      <span className="min-w-0 wrap-anywhere">{children}</span>
      <UpdateHere {...here} />
    </div>
  );
}

const isOlder = ({ update }: MachineSummary) =>
  (update?.state === "older" || update?.state === "failed") && !update.asks;

/** Updates every older server at the same time. Nothing while there are fewer than two. */
export function UpdateAll({ only }: { only?: readonly (string | null)[] }) {
  const { setup } = useDesktop();
  const { machines } = useMachines();
  const older = machines.filter(
    (row) => isOlder(row) && (!only || (row.update?.state === "older" && only.includes(row.id))),
  );
  if (!setup) return null;
  const group = older.length >= 2;
  const separate = only
    ?.filter((id) => !group || !older.some((row) => row.id === id))
    .map((id) => <UpdateHere key={id} machine={id} />);
  if (!group)
    return separate ?? (machines.length < 2 ? null : <div aria-hidden className="h-11.5" />);
  return (
    <div className="flex items-center gap-3 px-3.5 py-1.5">
      {!only && (
        <span className="min-w-0 flex-1 text-small text-muted">{older.length} older servers</span>
      )}
      <Button
        onClick={() => {
          for (const { id } of older) void setup.update(id);
        }}
      >
        {only && only.length !== older.length ? `Update ${older.length} servers` : "Update all"}
      </Button>
      {separate}
    </div>
  );
}

/** The update, below a failure that comes from a server which does not know the request yet. */
export function UpdateAfter({
  failure,
  ...here
}: HereProps & { failure: { code?: string | undefined } }) {
  return failure.code === errorCode.unknownMethod ? <UpdateHere {...here} /> : null;
}

/** `UpdateHere` for a computer by the id of its server, where this app has a connection to it. */
export function UpdateOf({ computer, className }: { computer: string; className?: string }) {
  const { machines } = useMachines();
  const machine = machines.find(({ serverId }) => serverId === computer)?.id ?? "";
  return <UpdateHere machine={machine} className={className} />;
}
