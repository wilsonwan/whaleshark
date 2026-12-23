import { useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { commandById, runCommand } from "../commands/registry";
import { connectionSummary } from "../connection";
import { Watch } from "../git/Watch";
import { currentView, getHistory, replaceView, showView, viewVisit } from "../history/history";
import { ProjectIcon } from "../projects";
import { savedSettings } from "@whaleshark/protocol";
import { useSavedSetting } from "../saved-settings";
import {
  ready,
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
  type SessionSource,
} from "../sessions";
import { Button } from "../ui/Button";
import { ListDetail } from "../ui/ListDetail";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/SearchSelect";
import { AllList } from "./AllList";
import { Item, type WatchLinks } from "./Item";
import { ReviewLeaveGuard } from "./LeaveGuard";
import { List } from "./List";
import { ForgePicker } from "./ListParts";
import {
  allView,
  eligible,
  listFor,
  listView,
  projectLabel,
  showListOf,
  type ForgeNavigation,
  type ForgeView,
} from "./navigation";
import { ForgeContext, type ReadItem } from "./reads";
import { createdNotices } from "./work";

let nextRoute = 0;
const allProjects = "*";
const { initial, min } = savedSettings["forge.width"];
const widths = { default: initial, min };
const chooseText = {
  pullRequests: "Choose a pull request to see it here",
  issues: "Choose an issue to see it here",
  runs: "Choose a run to see it here",
};

const hasForm = (detail: HTMLElement) => !!detail.querySelector("[data-forge-form]");

interface ForgeProps {
  view: ForgeView;
  navigation: ForgeNavigation;
  /** Every connection's projects, for the list of all of them. The view's own source when absent. */
  directory?: SessionSource;
}

export function Forge({ view, navigation, directory }: ForgeProps) {
  const own = useSource();
  const state = useSourceState();
  const visit = viewVisit();
  const skipFocus = useRef<ForgeView>(undefined);
  function redirect(next: ForgeView) {
    if (!document.activeElement?.closest("[data-forge]")) skipFocus.current = next;
    replaceView(next);
  }
  const connection = useConnection();
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  const options = eligible(state);
  const first = options[0];
  useLayoutEffect(() => {
    if (!view.project && !view.all && first && currentView(getHistory()) === view)
      replaceView(listView(first, view.tab));
  }, [view, first]);

  const [width, setWidth] = useSavedSetting("forge.width");
  const [dragged, setDragged] = useState<number>();
  const [read, setRead] = useState<ReadItem>();
  const [last, setLast] = useState<{ source: SessionSource; visit: number; links: WatchLinks }>();
  const remember = useMemo(
    () => (links?: WatchLinks) => setLast(links ? { source: own, visit, links } : undefined),
    [own, visit],
  );
  const offlineLinks = last?.source === own && last.visit === visit ? last.links : undefined;
  const online = ready(connection) && (!own.forMachine || own.machineId === view.machine);
  const { key } = useMemo(() => ({ connection, source: own, key: ++nextRoute }), [connection, own]);
  const reached = !!project && online;
  const problem =
    project && !online ? <Offline connection={connection} links={offlineLinks} /> : null;
  const repository = { view, connection, navigation, redirect, remember, onRead: setRead };
  const item = !view.item ? undefined : reached ? (
    <ReviewLeaveGuard work={() => navigation.projectMemory(view.project).work}>
      <Repository key={visit + "/" + key} {...repository} />
    </ReviewLeaveGuard>
  ) : (
    problem
  );
  const notice = createdNotices.has(view) && (
    <p role="status">
      <Revealed controls text={createdNotices.get(view)!} />
    </p>
  );
  const picker = <ProjectPicker view={view} />;
  const page = (children: ReactNode) => (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 wrap-anywhere">
      {children}
    </div>
  );
  const detail = item !== undefined && (
    <div className="flex flex-1 flex-col gap-3 p-4">
      {notice}
      {item}
    </div>
  );
  return (
    <ForgePicker.Provider value={picker}>
      <section data-forge="" aria-label="Forge" className="flex min-h-0 flex-1 flex-col">
        {view.all || reached ? (
          <ListDetail
            name="Forge list"
            place={view}
            takesFocus={() => {
              const skipped = skipFocus.current === view;
              skipFocus.current = undefined;
              return !skipped && visit === viewVisit();
            }}
            width={dragged ?? width}
            widths={widths}
            onWidthChange={(next, done) => {
              setDragged(done ? undefined : next);
              if (done) setWidth(next);
            }}
            onClose={() => showListOf(view)}
            canClose={(shown) => !hasForm(shown)}
            empty={chooseText[view.tab]}
            detail={detail || undefined}
            list={
              view.all ? (
                <SourceProvider source={directory ?? own}>
                  <AllProjects key={view.tab} view={view} read={read} />
                </SourceProvider>
              ) : (
                <Repository
                  key={[view.machine, view.project, view.tab, key].join("/")}
                  {...repository}
                  read={read}
                  list
                />
              )
            }
          />
        ) : (
          page(
            <>
              {!view.item && <div className="w-52">{picker}</div>}
              {notice}
              {problem}
              {!project && options.length === 0 && (
                <Button className="m-auto" onClick={() => runCommand(commandById("project.add"))}>
                  Add project
                </Button>
              )}
            </>,
          )
        )}
      </section>
    </ForgePicker.Provider>
  );
}

function ProjectPicker({ view }: { view: ForgeView }) {
  const state = useSourceState();
  const options = eligible(state);
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  const listed = project && !options.includes(project) ? [project, ...options] : options;
  const items = [
    ...(options.length > 1 ? [{ value: allProjects, label: "All projects" }] : []),
    ...listed.map((p) => ({
      value: p.id,
      label: projectLabel(p, listed, state?.machines),
      icon: <ProjectIcon project={p.id} name={p.name} />,
    })),
  ];
  if (!items.length) return null;
  return (
    <Select
      aria-label="Project"
      icon={!view.all && project && <ProjectIcon project={project.id} name={project.name} />}
      items={items}
      value={view.all ? allProjects : (project?.id ?? null)}
      placeholder="Choose a project"
      onValueChange={(id) => {
        if (id === allProjects) return showView(allView(view.tab));
        const chosen = options.find((row) => row.id === id);
        if (chosen) showView(listView(chosen, view.tab));
      }}
    />
  );
}

/** The list of all projects, begun again when the connections are others. */
function AllProjects({ view, read }: { view: ForgeView; read?: ReadItem }) {
  const source = useSource();
  const connection = useConnection();
  const { key } = useMemo(() => ({ source, connection, key: ++nextRoute }), [source, connection]);
  return <AllList key={key} view={view} projects={eligible(useSourceState())} read={read} />;
}

function Offline({ connection, links }: { connection: ConnectionStatus; links?: WatchLinks }) {
  const source = useSource();
  const state = useSourceState();
  return (
    <>
      <p>
        <Revealed
          controls
          text={
            connection.source === "server" &&
            connection.state.state === "connected" &&
            !connection.tooOld &&
            !connection.live
              ? "Waiting for the directory"
              : connectionSummary(connection).text
          }
        />
      </p>
      {links?.sessions.map((id) => {
        const session = state?.sessions.find((s) => s.id === id);
        return (
          session && (
            <Watch
              key={id}
              session={session}
              target={{
                ...links,
                identity: source,
                forge: true,
                offline: true,
                verify: null,
                current: () => false,
                refresh: () => {},
              }}
            />
          )
        );
      })}
    </>
  );
}

/** One project's list, or the item the view shows. */
function Repository({
  list = false,
  view: shown,
  read,
  connection,
  navigation,
  redirect,
  remember,
  onRead,
}: {
  list?: boolean;
  view: ForgeView;
  read?: ReadItem;
  connection: ConnectionStatus;
  navigation: ForgeNavigation;
  redirect: (next: ForgeView) => void;
  remember: (links?: WatchLinks) => void;
  onRead: (read: ReadItem) => void;
}) {
  const source = useSource();
  const [message, unavailable] = useState<string>();
  const picker = useContext(ForgePicker);
  const { machine, project, tab } = shown;
  const listed = useMemo(
    () => listFor({ kind: "forge", machine, project, tab }),
    [machine, project, tab],
  );
  const view = list ? listed : shown;
  const visit = viewVisit();
  const forge = useMemo(() => source.forge(project), [source, project]);
  const current = () =>
    (list || (visit === viewVisit() && currentView(getHistory()) === view)) &&
    source.getConnection() === connection &&
    (forge.current?.() ?? true) &&
    (!source.forMachine || source.forMachine(machine) === source) &&
    !!source.getState()?.projects.some((p) => p.id === project && p.machine === machine);
  const [reads] = useState(() => new Set<() => void>());
  const memory = navigation.projectMemory(project, forge.current);
  if (message)
    return (
      <div className={list ? "flex flex-col gap-3 p-3" : undefined}>
        {list && picker}
        <p role="alert">
          <Revealed controls text={message} />
        </p>
      </div>
    );
  return (
    <ForgeContext.Provider
      value={{ reads, work: memory.work, view, current, forge, unavailable, redirect, onRead }}
    >
      {list ? (
        <List memory={memory.filters} shown={shown} read={read} />
      ) : (
        <Item remember={remember} />
      )}
    </ForgeContext.Provider>
  );
}
