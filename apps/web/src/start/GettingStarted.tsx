import { Check } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Agents } from "../agents/Agents";
import { ConnectionNotice, LinuxLifetime, useDesktop } from "../connection";
import { localMachine } from "../desktop/server";
import { GuideLink } from "../help";
import { showView } from "../history/history";
import { focusComposer } from "../composer/focus";
import { ConnectionDialog } from "../machines/ConnectionDialog";
import { useMachines } from "../machines/context";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import { canRun } from "../new-session/choose";
import { newSessionKey } from "../composer/drafts";
import { selectTarget } from "../new-session/memory";
import { SourceProvider, useConnection, useSource, useSourceState } from "../sessions";
import { NewSessionAgentSetting } from "../settings/NewSessionAgent";
import { SettingsGroup } from "../settings/SettingsGroup";
import { openAddProject } from "../shell/overlays";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { finishGettingStarted } from "./progress";

type SectionId = "computer" | "agents" | "project";

function Section({
  number,
  title,
  done,
  summary,
  open,
  onToggle,
  children,
}: {
  number: number;
  title: string;
  done: boolean;
  summary: ReactNode;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section aria-label={title} className="rounded-card bg-fill">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex w-full items-center gap-3 rounded-card px-4 py-3 text-left hover:bg-hover"
      >
        <span
          aria-hidden
          className={cx(
            "grid size-6 shrink-0 place-items-center rounded-full text-small font-semibold",
            done ? "bg-done/15 text-done" : "bg-accent-soft text-accent",
          )}
        >
          {done ? <Check className="size-3.5" /> : number}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="text-ui font-medium">{title}</span>
          {!open && <span className="truncate text-small text-muted">{summary}</span>}
        </span>
        {done && <span className="sr-only">Done</span>}
      </button>
      {open && <div className="flex flex-col gap-3 px-4 pt-1 pb-4">{children}</div>}
    </section>
  );
}

const names = (items: { name: string }[]) =>
  new Intl.ListFormat(undefined, { type: "conjunction" }).format(items.map((item) => item.name));

/** What a person needs before a first session: a server, an agent that is ready and a project. */
export function GettingStarted() {
  const root = useSource();
  const { machines } = useMachines();
  const { localServer } = useDesktop();
  const others = machines.filter((machine) => machine.kind === "ssh");
  const here = machines.find((machine) => machine.id === localMachine)?.state;
  const noLinux = here?.state === "not-installed" && here.reason === "no-linux";
  const client = localServer === false || (noLinux && others.length > 0);
  const first = client ? others[0]?.id : localMachine;
  const source = (first ? root.forMachine?.(first) : undefined) ?? root;
  return (
    <SourceProvider source={source}>
      <Steps client={client} noLinux={noLinux} machine={first ?? null} />
    </SourceProvider>
  );
}

function Steps({
  client,
  noLinux,
  machine,
}: {
  client: boolean;
  noLinux: boolean;
  machine: string | null;
}) {
  const source = useSource();
  const connection = useConnection();
  const state = useSourceState();
  useListAgentsWhenShown(source, "start");
  const { list } = useAgentList(source);
  const server = connection.source === "server" ? connection.state : null;
  const starting = server?.state === "connecting" && server.starting;
  const checking = !server || (server.state === "connecting" && !starting);
  const running =
    connection.source === "sample" || (server?.state === "connected" && connection.live);
  const agents = list.status === "listed" ? list.agents : [];
  const ready = agents.filter(canRun);
  const projects = (state?.projects ?? []).filter(
    (project) => !source.forMachine || project.machine === machine,
  );
  const [adding, setAdding] = useState(false);
  const done: Record<SectionId, boolean> = {
    computer: running,
    agents: ready.length > 0,
    project: projects.length > 0,
  };
  const next = (["computer", "agents", "project"] as const).find((id) => !done[id]) ?? null;
  const [chosen, choose] = useState<SectionId | null | undefined>(undefined);
  const open = chosen === undefined ? next : chosen;
  const toggle = (id: SectionId) => choose(open === id ? null : id);
  const canStart = ready.length > 0 && projects.length > 0;

  function start() {
    finishGettingStarted();
    const project = projects[0];
    if (project && machine) selectTarget(machine, project.id);
    showView({ kind: "new" });
    queueMicrotask(() => focusComposer(newSessionKey));
  }

  return (
    <div data-view="start" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-4 px-4 py-8">
        <div className="flex flex-col gap-1 px-1">
          <h1 className="sr-only">Getting started</h1>
          <p className="text-muted">
            Three steps before a first session: a server, an agent that is ready, and a project.
          </p>
          <GuideLink page="docs/get-started.md">Read the guide</GuideLink>
        </div>
        <Section
          number={1}
          title={client ? "Add a connection" : "This computer"}
          done={done.computer}
          open={open === "computer"}
          onToggle={() => toggle("computer")}
          summary={
            running
              ? client
                ? "Connected"
                : "Whaleshark is running on this computer"
              : checking
                ? "Checking…"
                : starting
                  ? "The server is starting"
                  : "Needs attention"
          }
        >
          {client && !machine ? (
            <div className="flex items-center gap-3">
              <p className="min-w-0 flex-1 text-muted">
                This computer runs no server of its own. Add a connection to one.
              </p>
              <Button variant="primary" onClick={() => setAdding(true)}>
                Add a connection
              </Button>
              {adding && <ConnectionDialog others={0} onClose={() => setAdding(false)} />}
            </div>
          ) : running ? (
            <>
              <p className="flex items-center gap-2">
                <Check aria-hidden className="size-4 text-done" />
                {client ? "Connected" : "Whaleshark is running on this computer"}
              </p>
              {!client && <LinuxLifetime />}
            </>
          ) : checking ? (
            <p className="text-muted">Checking…</p>
          ) : (
            <>
              <ConnectionNotice hasData={false} />
              {noLinux && (
                <div>
                  <Button onClick={() => setAdding(true)}>Add a connection</Button>
                  {adding && <ConnectionDialog others={0} onClose={() => setAdding(false)} />}
                </div>
              )}
            </>
          )}
        </Section>
        <Section
          number={2}
          title="Agents"
          done={done.agents}
          open={open === "agents"}
          onToggle={() => toggle("agents")}
          summary={
            list.status === "loading"
              ? "Checking…"
              : ready.length
                ? `${names(ready)} ready`
                : "No agent is ready yet"
          }
        >
          {!running ? (
            <p className="text-muted">The agents show once the server runs.</p>
          ) : (
            <>
              <Agents />
              <SettingsGroup title="Default for new sessions">
                <NewSessionAgentSetting />
              </SettingsGroup>
            </>
          )}
        </Section>
        <Section
          number={3}
          title="First project"
          done={done.project}
          open={open === "project"}
          onToggle={() => toggle("project")}
          summary={projects.length ? names(projects) : "None yet"}
        >
          {projects.length > 0 && (
            <ul className="flex flex-col gap-1">
              {projects.map((project) => (
                <li key={project.id} className="flex items-center gap-2">
                  <Check aria-hidden className="size-4 text-done" />
                  <Revealed text={project.name} />
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!running}
              onClick={() => openAddProject("start", machine ?? undefined, "existing")}
            >
              Open a folder
            </Button>
            <Button
              disabled={!running}
              onClick={() => openAddProject("start", machine ?? undefined, "clone")}
            >
              Clone by URL
            </Button>
          </div>
        </Section>
        <div className="flex items-center justify-between gap-3 px-1 pt-2">
          <Button
            onClick={() => {
              finishGettingStarted();
              showView({ kind: "new" });
            }}
          >
            {next === null ? "Close" : "Set up later"}
          </Button>
          <Button
            variant="primary"
            disabled={!canStart}
            title={canStart ? undefined : "Start needs an agent that is ready and a project"}
            onClick={start}
          >
            Start
          </Button>
        </div>
      </div>
    </div>
  );
}
