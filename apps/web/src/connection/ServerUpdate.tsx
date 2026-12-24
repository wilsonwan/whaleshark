import { errorCode } from "@whaleshark/protocol";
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
const waitingText = "Updates when its work is done";

/** Where the update of the server of a computer stands. Undefined when there is none to do. */
export function useUpdateStage(id: string | null | undefined): UpdateStage | undefined {
  const { setup } = useDesktop();
  const { machines } = useMachines();
  return setup && machines.find((machine) => machine.id === id)?.update;
}

/** The titles of the sessions there that work, or with `waiting` of those that need the person. */
function useTitles(id: string, waiting: boolean) {
  const sessions = useSourceState()?.sessions ?? [];
  return sessions
    .filter(
      ({ machine, archivedAt, state }) =>
        machine === id &&
        archivedAt === null &&
        (state === "needs-you" || (!waiting && state === "working")),
    )
    .map(({ title }) => title);
}

export function waitingWords(needYou: readonly string[]) {
  if (needYou.length === 0) return waitingText;
  return needYou.length === 1
    ? `${waitingText}. “${needYou[0]}” needs you`
    : `${waitingText}. ${needYou.length} sessions need you`;
}

export function whatStops(computer: string, sessions: readonly string[]) {
  if (sessions.length === 0)
    return `This stops what runs on ${computer} now, such as a command in a terminal.`;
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
  if (!setup || (stage?.state !== "older" && stage?.state !== "failed")) return null;
  const again = stage.state === "failed";
  return (
    <>
      <Button
        variant={variant}
        aria-label={`${again ? "Try again to update" : "Update"} the server on ${name}`}
        onClick={() => (stage.asks ? setAsking(true) : void setup.update(id))}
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

function WaitingActions({ id, hurries }: { id: string; hurries: boolean }) {
  const { setup } = useDesktop();
  const name = inSentence(useMachineName(id));
  const working = useTitles(id, false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string>();
  if (!setup) return null;
  const act = async (change: "hurryUpdate" | "cancelUpdate") => {
    setProblem(undefined);
    const reply = await setup[change](id);
    if (!reply.ok) setProblem(reply.message);
  };
  const hurry = async () => {
    if ((await setup.updateStops(id)) === false) await act("hurryUpdate");
    else setAsking(true);
  };
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {hurries ? <Button onClick={() => void hurry()}>Update now</Button> : null}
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

function wordsOf(stage: UpdateStage, needYou: readonly string[]) {
  switch (stage.state) {
    case "older":
      return "The server is older";
    case "waiting":
      return waitingWords(needYou);
    case "updating":
      return "Updating the server…";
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
  const needYou = useTitles(id, true);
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
          <span className="min-w-0">{wordsOf(stage, needYou)}</span>
        </p>
      ) : null}
      {"keepOpen" in stage && stage.keepOpen ? (
        <p className="text-muted">Keep the app open.</p>
      ) : null}
      {stage.state === "failed" && !brief ? (
        <p className="whitespace-pre-line text-error wrap-anywhere">{stage.problem}</p>
      ) : null}
      {stage.state === "waiting" ? (
        <WaitingActions id={id} hurries={!(stage.keepOpen && stage.busy)} />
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
export function UpdateAll() {
  const { setup } = useDesktop();
  const older = useMachines().machines.filter(isOlder);
  if (!setup || older.length < 2) return null;
  return (
    <div className="flex items-center gap-3 px-3.5 py-1.5">
      <span className="min-w-0 flex-1 text-small text-muted">{older.length} older servers</span>
      <Button
        onClick={() => {
          for (const { id } of older) void setup.update(id);
        }}
      >
        Update all
      </Button>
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
