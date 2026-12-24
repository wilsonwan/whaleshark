import { Check, FolderPlus } from "lucide-react";
import { useId, type ReactNode, type RefObject } from "react";
import { AgentRows } from "../agents";
import { GitHubSignInHost } from "../github";
import { useDesktop } from "../connection";
import { inSentence, isFirstOfClient, useMachineName, useMachines } from "../machines";
import { useAgentList, useListAgentsWhenShown } from "../new-session";
import { FoldersToAdd } from "../projects";
import { SourceProvider, useSource } from "../sessions";
import { type AddProjectFrom, openAddProject } from "../shell";
import { DefaultPermissionMode } from "../settings";
import { Button } from "../ui/Button";
import { DialogTitle } from "../ui/Dialog";

/** Says that a computer is ready, with what the person may still do there. */
export function ReadyPage({
  machine,
  from,
  title,
  onDone,
}: {
  machine: string;
  /** Where the page is open, to come back to it after another folder was added. */
  from: AddProjectFrom;
  title: RefObject<HTMLHeadingElement | null>;
  onDone: () => void;
}) {
  const root = useSource();
  return (
    <SourceProvider source={root.forMachine?.(machine) ?? root}>
      <GitHubSignInHost>
        <Page machine={machine} from={from} title={title} onDone={onDone} />
      </GitHubSignInHost>
    </SourceProvider>
  );
}

function Page({
  machine,
  from,
  title,
  onDone,
}: {
  machine: string;
  from: AddProjectFrom;
  title: RefObject<HTMLHeadingElement | null>;
  onDone: () => void;
}) {
  const name = useMachineName(machine);
  const { machines } = useMachines();
  const { localServer } = useDesktop();
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-8 pt-8 pb-2">
        <header className="flex flex-col items-center gap-2 text-center">
          <span
            aria-hidden
            className="mb-2 flex size-14 items-center justify-center rounded-dialog bg-done/12 text-done"
          >
            <Check className="size-7" />
          </span>
          <DialogTitle ref={title} className="text-heading outline-none wrap-anywhere">
            {name} is ready
          </DialogTitle>
          <p className="text-muted wrap-anywhere">
            Agents work on {inSentence(name)}, also when this computer is off.
          </p>
        </header>
        <Agents place={inSentence(name)} />
        {isFirstOfClient(machine, machines, localServer) && (
          <div className="-mx-3.5">
            <DefaultPermissionMode description={null} />
          </div>
        )}
        <Group title="Folders">
          {(id) => (
            <>
              <FoldersToAdd machine={machine} labelledBy={id} />
              <Button
                icon={<FolderPlus />}
                className="mt-1 self-start"
                onClick={() => openAddProject(from, machine)}
              >
                Another folder…
              </Button>
            </>
          )}
        </Group>
      </div>
      <footer className="flex justify-end px-8 pt-3 pb-6">
        <Button variant="primary" onClick={onDone}>
          Done
        </Button>
      </footer>
    </>
  );
}

function Group({ title, children }: { title: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col">
      <h3 id={id} className="pb-1 text-small text-muted">
        {title}
      </h3>
      {children(id)}
    </section>
  );
}

function Agents({ place }: { place: string }) {
  const source = useSource();
  useListAgentsWhenShown(source, "start");
  const { list, reload } = useAgentList(source);
  return (
    <Group title="Agents">
      {() =>
        list.status === "failed" ? (
          <div role="alert" className="flex items-center gap-3">
            <p className="min-w-0 flex-1 text-small text-error wrap-anywhere">{list.message}</p>
            <Button size="small" onClick={reload}>
              Try again
            </Button>
          </div>
        ) : list.status === "listed" ? (
          <AgentRows agents={list.agents} list={list} place={place} />
        ) : (
          <p role="status" className="py-2 text-muted">
            Looking for agents…
          </p>
        )
      }
    </Group>
  );
}
