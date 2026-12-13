import { useLayoutEffect, useMemo, useState } from "react";
import { currentView, getHistory, replaceView, showView, viewVisit } from "../history/history";
import { connectionSummary } from "../connection/status";
import { useConnection, useSource, useSourceState, type ConnectionStatus } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/Select";
import { Tabs } from "../ui/Tabs";
import {
  eligible,
  forgeFocus,
  listView,
  tabs,
  type ForgeView,
  type ForgeNavigation,
  type Tab,
} from "./navigation";
import { ForgeContext } from "./reads";
import { List } from "./List";
import { Item } from "./Item";

let nextRoute = 0;
export function Forge({ view, navigation }: { view: ForgeView; navigation: ForgeNavigation }) {
  const state = useSourceState();
  const visit = viewVisit();
  useLayoutEffect(() => {
    if (visit === viewVisit()) forgeFocus()?.focus();
  }, [visit]);
  const source = useSource();
  const connection = useConnection();
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  const options = eligible(state);
  const first = options[0];
  useLayoutEffect(() => {
    if (!view.project && first && currentView(getHistory()) === view)
      replaceView(listView(first, view.tab));
  }, [view, first]);
  const machines = new Map(state?.machines.map((m) => [m.id, m.name]));
  const items = (project && !options.includes(project) ? [project, ...options] : options).map(
    (p) => ({ value: p.id, label: p.name + " · " + (machines.get(p.machine) ?? p.machine) }),
  );
  const online = ready(connection) && (!source.forMachine || source.machineId === view.machine);
  const key = useMemo(() => ++nextRoute, [connection, source]);
  return (
    <section
      data-forge=""
      aria-label="Forge"
      className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 wrap-anywhere"
    >
      <div className="flex items-center gap-2">
        Project
        <Select
          aria-label="Project"
          items={items}
          value={project?.id ?? null}
          placeholder="Choose a project"
          onValueChange={(id) => {
            const p = options.find((row) => row.id === id);
            if (p) showView(listView(p, view.tab));
          }}
        />
      </div>
      {!project ? (
        <p>No projects are available. Add a project or choose another machine.</p>
      ) : !online ? (
        <p>
          <Revealed
            controls
            text={
              connection.source === "server" &&
              connection.state.state === "connected" &&
              !connection.live
                ? "Waiting for the directory"
                : connectionSummary(connection).text
            }
          />
        </p>
      ) : (
        <Repository
          key={visit + "/" + key}
          view={view}
          connection={connection}
          navigation={navigation}
        />
      )}
    </section>
  );
}

function Repository({
  view,
  connection,
  navigation,
}: {
  view: ForgeView;
  connection: ConnectionStatus;
  navigation: ForgeNavigation;
}) {
  const source = useSource();
  const [message, unavailable] = useState<string>();
  const visit = viewVisit();
  const forge = useMemo(() => source.forge(view.project), [source, view.project]);
  const current = () =>
    visit === viewVisit() &&
    currentView(getHistory()) === view &&
    source.getConnection() === connection &&
    (!source.forMachine || source.forMachine(view.machine) === source) &&
    !!source.getState()?.projects.some((p) => p.id === view.project && p.machine === view.machine);
  if (message)
    return (
      <p role="alert">
        <Revealed controls text={message} />
      </p>
    );
  return (
    <ForgeContext.Provider value={{ view, current, forge, unavailable }}>
      <Tabs
        aria-label="Forge lists"
        value={view.tab}
        tabs={Object.entries(tabs).map(([value, label]) => ({ value: value as Tab, label }))}
        onValueChange={(tab) => showView({ ...view, item: undefined, tab })}
      />
      {view.item ? <Item /> : <List memory={navigation.projectMemory(view.project).filters} />}
    </ForgeContext.Provider>
  );
}
