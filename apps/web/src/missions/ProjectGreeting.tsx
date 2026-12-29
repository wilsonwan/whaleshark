import type { Mission } from "@whaleshark/protocol";
import { FolderPlus, Lightbulb, ListTodo } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { focusComposer, sessionDraft } from "../composer";
import { missionsOf } from "../sessions";
import { Button } from "../ui/Button";
import { beginMessage } from "./act";
import type { ChatThreads } from "./chat-threads";
import { ProjectLayer } from "./ProjectLayer";
import { useProject } from "./use";

const nothing = () => () => {};

const messages = {
  plan: "Let’s make a plan for this project together. First ask me what you need to know. Then suggest the first pieces of work. Don’t start anything yet.",
  ideas: "Help me to collect ideas for this project. Ask me one question at a time.",
};

/**
 * The project whose chat begins with a greeting. Null for a conversation without one, and
 * undefined while that is not known.
 */
export function useGreeting(chat: ChatThreads | null): Mission | null | undefined {
  const { source, machine, mission: id } = chat ?? {};
  const store = source && missionsOf(source, machine!);
  useEffect(() => (id === undefined ? undefined : store?.follow(id)), [store, id]);
  const read = () => (id === undefined ? null : store?.mission(id));
  const mission = useSyncExternalStore(store?.subscribe ?? nothing, read, read);
  return mission && mission.opening === undefined ? null : mission;
}

function Words({ title, mission }: { title: string; mission: Mission }) {
  const lacks = (part: string) => mission.standIn?.includes(part) ?? false;
  const name = <span className="font-medium">{title}</span>;
  if (mission.opening === "begins")
    return (
      <>
        The coordinator of {name} first looks at{" "}
        {lacks("goal") ? "the folders" : lacks("folder") ? "the goal" : "the goal and the folders"},
        and suggests where to begin. Nothing starts before you say so. You can write at any time.
      </>
    );
  return (
    <>
      {lacks("goal") ? (
        <>{name} is ready. </>
      ) : (
        <>
          {name} is ready. Its goal is saved, and the coordinator reads it with your first
          message.{" "}
        </>
      )}
      Write what you want to do, one thing or a whole list.
    </>
  );
}

/** What the app says at the start of the chat of a project. It is no message. */
export function ProjectGreeting({
  greeting,
  chat: { source, machine, mission: id },
  session,
}: {
  greeting: Mission;
  chat: ChatThreads;
  session: string;
}) {
  const project = useProject(machine, id);
  const [isAdding, setAdding] = useState(false);
  const adds = useRef<HTMLButtonElement>(null);
  const title = project?.data.title ?? greeting.title;
  const isArchived = (project ? project.data.archivedAt : greeting.archivedAt) !== null;

  function begin(words: string) {
    if (sessionDraft(source, session).read().text.includes(words)) focusComposer(session, "end");
    else beginMessage(source, session, words);
  }

  return (
    <section
      aria-label="Start of the project"
      data-greeting
      className="flex flex-col gap-3 pb-1 select-none"
    >
      <p className="wrap-anywhere">
        <Words title={title} mission={greeting} />
        {!isArchived && greeting.opening !== "begins" && " Here are some ways to begin:"}
      </p>
      {!isArchived && (
        <div role="group" aria-label="Ways to begin" className="flex flex-wrap gap-2">
          <Button size="small" icon={<ListTodo aria-hidden />} onClick={() => begin(messages.plan)}>
            Make a plan
          </Button>
          <Button
            ref={adds}
            size="small"
            icon={<FolderPlus aria-hidden />}
            disabled={!project || project.isAway}
            onClick={() => setAdding(true)}
          >
            Add a folder
          </Button>
          <Button
            size="small"
            icon={<Lightbulb aria-hidden />}
            onClick={() => begin(messages.ideas)}
          >
            Collect ideas
          </Button>
        </div>
      )}
      {isAdding && project && (
        <AddFolder project={project} opener={() => adds.current} onClose={() => setAdding(false)} />
      )}
    </section>
  );
}

/** Opens the place where a project gets a folder. */
function AddFolder({
  project,
  opener,
  onClose,
}: Pick<Parameters<typeof ProjectLayer>[0], "project" | "opener" | "onClose">) {
  return (
    <ProjectLayer
      kind="change"
      addsContext
      project={project}
      anchor={opener}
      opener={opener}
      onArchive={() => {}}
      onClose={onClose}
    />
  );
}
