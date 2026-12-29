import type { MissionRulesChange } from "@whaleshark/protocol";
import {
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { showRules } from "../layout";
import { missionsOf, projectKey } from "../sessions";
import { cx } from "../ui/classes";
import { useKeepInPlace } from "../ui/keep-in-place";
import { Revealed } from "../ui/Revealed";
import { useCall } from "./act";
import { type ChatThreads, ChatThreadsContext } from "./chat-threads";
import { Failure } from "./rows";

const press =
  "h-7 shrink-0 rounded-row px-1 whitespace-nowrap transition-colors hover:text-primary aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:hover:text-muted";
const link = cx(press, "underline underline-offset-2");

const words = ({ undone }: MissionRulesChange) =>
  undone ? "Change of the rules undone" : "Rules changed";

function Side() {
  return <span aria-hidden className="min-w-0 flex-1 border-t border-dashed border-line-strong" />;
}

function Lines({ name, text }: { name: string; text: string }) {
  return (
    text && (
      <div className="min-w-0">
        <h4 className="text-muted">{name}</h4>
        <p className="whitespace-pre-wrap wrap-anywhere select-text">
          <Revealed text={text} controls />
        </p>
      </div>
    )
  );
}

/** The words, which open what changed, with something after them and under them. */
function Line({
  rules,
  children,
  below,
}: {
  rules: MissionRulesChange;
  children?: ReactNode;
  below?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const keep = useKeepInPlace();
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col text-small">
      <div className="flex h-7 min-w-0 items-center gap-2 text-muted select-none">
        <Side />
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          className={press}
          onClick={() => keep(() => setOpen(!open))}
        >
          {words(rules)}
        </button>
        {children}
        <Side />
      </div>
      {below}
      <div id={id} hidden={!open}>
        {open && (
          <div className="mt-1 flex min-w-0 flex-col gap-2 rounded-row border border-line px-3 py-2">
            <Lines name="Added" text={rules.added} />
            <Lines name="Taken out" text={rules.removed} />
          </div>
        )}
      </div>
    </div>
  );
}

/** Opens the rules beside the chat, with the focus on their tab. */
function openRules({ machine, mission }: ChatThreads) {
  showRules(projectKey({ machine, id: mission }));
  requestAnimationFrame(() =>
    document
      .querySelector<HTMLElement>('[data-region="project"] [role="tab"][aria-selected="true"]')
      ?.focus(),
  );
}

const nothing = () => () => {};

function LineInChat({ chat, rules }: { chat: ChatThreads; rules: MissionRulesChange }) {
  const { machine, mission, source } = chat;
  const store = missionsOf(source, machine);
  const read = () => store?.missions();
  const project = useSyncExternalStore(store?.subscribe ?? nothing, read, read);
  const { busy, failure, call } = useCall(store);
  const [undoing, setUndoing] = useState<"asked" | "done">();
  const show = useRef<HTMLButtonElement>(null);
  const shown = { ...rules, undone: rules.undone || undoing === "done" };
  const isUndoneHere = shown.undone && undoing !== undefined;
  const canUndo =
    !shown.undone && !!project?.undoesRules && project.rows.get(mission)?.data.archivedAt === null;
  const isOff = busy || project?.connection === undefined;

  useLayoutEffect(() => {
    if (isUndoneHere && document.activeElement === document.body) show.current?.focus();
  }, [isUndoneHere]);

  async function takeBack() {
    if (isOff) return;
    setUndoing("asked");
    const result = await call("missions.undoRules", { id: mission, change: rules.change });
    setUndoing(result && "done");
  }

  return (
    <Line
      rules={shown}
      below={
        <>
          {!shown.undone && failure && (
            <div className="text-center">
              <Failure>{failure}</Failure>
            </div>
          )}
          <span role="status" className="sr-only">
            {isUndoneHere && "The change of the rules was undone."}
          </span>
        </>
      }
    >
      <button
        ref={show}
        type="button"
        aria-label="Show the rules"
        className={link}
        onClick={() => openRules(chat)}
      >
        Show
      </button>
      {canUndo && (
        <button
          type="button"
          aria-label="Undo the change of the rules"
          aria-disabled={isOff || undefined}
          className={link}
          onClick={() => void takeBack()}
        >
          Undo
        </button>
      )}
    </Line>
  );
}

/** Says in the chat of a project that its coordinator changed the rules. Elsewhere it only says so. */
export function RulesLine({ rules }: { rules: MissionRulesChange }) {
  const chat = useContext(ChatThreadsContext);
  return chat ? <LineInChat chat={chat} rules={rules} /> : <Line rules={rules} />;
}
