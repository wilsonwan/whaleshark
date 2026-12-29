import { errorCode, missionLookFor } from "@whaleshark/protocol";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import {
  type Missions,
  type Session,
  sessionTitle,
  type SessionSource,
  useSourceState,
} from "../../sessions";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Revealed } from "../../ui/Revealed";
import { agentIn, coordinatorProblem, useStartingAgent } from "../AgentLine";
import { Failure } from "../rows";
import { moveIn, type Problem, problemOf, projectMaker } from "./move-in";
import type { Destination } from "./ProjectChoice";

interface QuestionProps {
  session: Session;
  into: Destination;
  /** The source of every computer that the page shows. */
  source: SessionSource;
  /** Where the focus goes when nothing was moved. */
  returnFocus: () => HTMLElement | boolean;
  onClose: () => void;
  /** Called once the session is a thread, which the project lists then. */
  onMoved: (mission: string, thread: string) => void;
}

interface Make {
  /** Gives the id of the new project. */
  run: () => Promise<string>;
  /** Whether it is not known yet if the agent can coordinate. */
  isLoading: boolean;
  /** Why the project cannot be made now. */
  refusal: string | undefined;
}

/** Asks whether a session is to move into a project, moves it, and says what went wrong. */
export function MoveQuestion(props: QuestionProps & { store: Missions }) {
  return props.into.id === undefined ? <IntoNewProject {...props} /> : <Question {...props} />;
}

/** The project gets what the form for a new one begins with, and no folder. */
function IntoNewProject({ store, ...props }: QuestionProps & { store: Missions }) {
  const { title } = props.into;
  const from = useStartingAgent();
  const mode = useSourceState()?.settings?.defaultPermissionMode ?? null;
  const [make] = useState(() => projectMaker(store));
  const { starting } = from;
  const isLoading = from.list.status === "loading";
  const refusal = isLoading
    ? undefined
    : coordinatorProblem(agentIn(from, starting), undefined, mode);
  async function run() {
    const { icon, color } = missionLookFor(title);
    return make({
      title,
      icon,
      ...(store.snapshot().hasLooks && color && { color }),
      coordinator: starting!,
      worker: starting!,
    });
  }
  return <Question {...props} make={{ run, isLoading, refusal }} />;
}

function Question({
  session,
  into,
  source,
  make,
  returnFocus,
  onClose,
  onMoved,
}: QuestionProps & { make?: Make }) {
  const [step, setStep] = useState<"rests" | "waits" | "moves">("rests");
  const [problem, setProblem] = useState<Problem>();
  const [lowers, setLowers] = useState(false);
  const [made, setMade] = useState<string>();
  const isDone = useRef(false);
  const main = useRef<HTMLButtonElement>(null);
  const mission = into.id ?? made;
  const refusal = mission === undefined ? make?.refusal : undefined;
  const isBusy = step !== "rests";

  async function move() {
    setStep("moves");
    setProblem(undefined);
    try {
      let id = mission;
      if (id === undefined) setMade((id = await make!.run()));
      const thread = await moveIn(source, id, session, lowers);
      isDone.current = true;
      onMoved(id, thread);
    } catch (thrown) {
      const found = problemOf(thrown);
      if (found.code === errorCode.modeTooHigh) setLowers(true);
      else setProblem(found);
      setStep("rests");
    }
  }

  function press() {
    if (isBusy || refusal !== undefined) return;
    if (mission === undefined && make?.isLoading) setStep("waits");
    else void move();
  }

  const goOn = useEffectEvent(() => {
    if (refusal === undefined) void move();
    else setStep("rests");
  });
  const canGoOn = step === "waits" && !make?.isLoading;
  useEffect(() => {
    if (canGoOn) goOn();
  }, [canGoOn]);

  const own = <Named text={sessionTitle(session)} />;
  const project = <Named text={into.title} />;
  return (
    <Dialog
      open
      title={
        <span className="line-clamp-3 wrap-anywhere whitespace-normal">
          {lowers ? (
            <>Lower the permission of {own}?</>
          ) : into.id === undefined ? (
            <>
              Move {own} into a new project {project}?
            </>
          ) : (
            <>
              Move {own} into {project}?
            </>
          )}
        </span>
      }
      initialFocus={main}
      finalFocus={() => (isDone.current ? false : returnFocus())}
      onOpenChange={(next) => !next && !isBusy && onClose()}
      footer={
        <>
          <Button variant="quiet" disabled={isBusy} focusableWhenDisabled onClick={onClose}>
            Cancel
          </Button>
          <Button
            ref={main}
            variant="primary"
            disabled={isBusy || refusal !== undefined}
            focusableWhenDisabled
            onClick={press}
          >
            {isBusy
              ? "Moving…"
              : problem
                ? "Try again"
                : lowers
                  ? "Move and lower it"
                  : "Move session"}
          </Button>
        </>
      }
    >
      {lowers ? (
        <Text key="lowers" isNew>
          <p>
            This session may do more than the project allows. Moving it lowers its permission to
            that of the project.
          </p>
          <p>It keeps the lower permission when it leaves the project again.</p>
        </Text>
      ) : (
        <Text>
          <p>
            The session itself becomes a thread. Nothing is copied, archived or deleted, and what it
            does now goes on.
          </p>
          <p>
            From its next message on it follows the rules of the project, and the coordinator can
            read it and write to it.
          </p>
          <p>You can take it out again.</p>
        </Text>
      )}
      {made !== undefined && (problem || lowers) && (
        <p role="status" className="wrap-anywhere">
          {problem ? (
            <>The project {project} was made, but the session could not move into it.</>
          ) : (
            <>The project {project} was made. The session is not in it yet.</>
          )}
        </p>
      )}
      <Failure>{refusal ?? problem?.text ?? ""}</Failure>
    </Dialog>
  );
}

const Named = ({ text }: { text: string }) => (
  <>
    “<Revealed text={text} />”
  </>
);

/** `isNew` says that it takes the place of another text, which a screen reader has to hear. */
function Text({ isNew = false, children }: { isNew?: boolean; children: ReactNode }) {
  return (
    <div role={isNew ? "alert" : undefined} className="flex flex-col gap-2">
      {children}
    </div>
  );
}
