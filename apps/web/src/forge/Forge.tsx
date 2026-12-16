import { ProjectIcon } from "../projects/ProjectIcon";
import { commandById, runCommand } from "../commands/registry";
import { Dialog } from "../ui/Dialog";
import { Button } from "../ui/Button";
import { useContext, useLayoutEffect, useMemo, useState, useRef } from "react";
import { ForgePicker } from "./ListParts";
import {
  blockViewChange,
  currentView,
  getHistory,
  replaceView,
  showView,
  viewVisit,
} from "../history/history";
import { connectionSummary } from "../connection/status";
import { useConnection, useSource, useSourceState, type ConnectionStatus } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/SearchSelect";
import { AllList } from "./AllList";
import {
  allView,
  eligible,
  forgeFocus,
  listView,
  projectLabel,
  type ForgeView,
  type ForgeNavigation,
} from "./navigation";
import { ForgeContext } from "./reads";
import { List } from "./List";
import { createdNotices } from "./work";
import { Item, type WatchLinks } from "./Item";
import { Watch } from "../git/Watch";
import { ReviewBinding, type ReviewWork } from "./review-guard";

let nextRoute = 0;
const allProjects = "*";
export function Forge({ view, navigation }: { view: ForgeView; navigation: ForgeNavigation }) {
  const state = useSourceState();
  const visit = viewVisit();
  const [binding, bind] = useState<ReviewWork>();
  const [leave, setLeave] = useState<() => void>();
  useLayoutEffect(() => {
    setLeave(undefined);
    if (binding?.visit !== visit) return;
    return blockViewChange((proceed) => {
      const work = navigation.projectMemory(view.project).work;
      const draft = work.get(binding.key)?.drafts.get("review");
      if (draft?.form === "review" && draft.draft.comments.length) {
        setLeave(() => proceed);
        return;
      }
      proceed();
    });
  }, [binding, visit, view, navigation]);
  const skipFocus = useRef<ForgeView>(undefined);
  function redirect(next: ForgeView) {
    if (!document.activeElement?.closest("[data-forge]")) skipFocus.current = next;
    replaceView(next);
  }
  useLayoutEffect(() => {
    if (visit === viewVisit() && skipFocus.current !== view) forgeFocus()?.focus();
    skipFocus.current = undefined;
  }, [visit, view]);
  const source = useSource();
  const connection = useConnection();
  const project = state?.projects.find((p) => p.id === view.project && p.machine === view.machine);
  const options = eligible(state);
  const first = options[0];
  useLayoutEffect(() => {
    if (!view.project && !view.all && first && currentView(getHistory()) === view)
      replaceView(listView(first, view.tab));
  }, [view, first]);

  const listed = project && !options.includes(project) ? [project, ...options] : options;
  const items = [
    ...(options.length > 1 ? [{ value: allProjects, label: "All projects" }] : []),
    ...listed.map((p) => ({
      value: p.id,
      label: projectLabel(p, listed, state?.machines),
      icon: <ProjectIcon project={p.id} name={p.name} />,
    })),
  ];
  const [last, setLast] = useState<{ source: typeof source; visit: number; links: WatchLinks }>();
  const remember = useMemo(
    () => (links?: WatchLinks) => setLast(links ? { source, visit, links } : undefined),
    [source, visit],
  );
  const picker = items.length > 0 && (
    <div className="w-52">
      <Select
        aria-label="Project"
        icon={project && <ProjectIcon project={project.id} name={project.name} />}
        items={items}
        value={view.all ? allProjects : (project?.id ?? null)}
        placeholder="Choose a project"
        onValueChange={(id) => {
          if (id === allProjects) return showView(allView(view.tab));
          const p = options.find((row) => row.id === id);
          if (p) showView(listView(p, view.tab));
        }}
      />
    </div>
  );
  const offlineLinks = last?.source === source && last.visit === visit ? last.links : undefined;
  const online = ready(connection) && (!source.forMachine || source.machineId === view.machine);
  const barShown = !!view.all || (!!project && online);
  const { key } = useMemo(() => ({ connection, source, key: ++nextRoute }), [connection, source]);
  return (
    <ForgePicker.Provider value={picker}>
      <section
        data-forge=""
        aria-label="Forge"
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto p-4 wrap-anywhere"
      >
        <Dialog
          title="Leave with pending review comments?"
          open={!!leave}
          onOpenChange={(open) => {
            if (!open) setLeave(undefined);
          }}
          footer={
            <>
              <Button onClick={() => setLeave(undefined)}>Stay</Button>
              <Button
                onClick={() => {
                  setLeave(undefined);
                  leave?.();
                }}
              >
                Leave
              </Button>
            </>
          }
        >
          Unsubmitted comments will stay in this window.
        </Dialog>
        {!view.item && !barShown && picker}
        {createdNotices.has(view) && (
          <p role="status">
            <Revealed controls text={createdNotices.get(view)!} />
          </p>
        )}
        {view.all ? (
          <AllList key={visit + "/" + view.tab} view={view} projects={options} />
        ) : !project ? (
          !items.length && (
            <Button className="m-auto" onClick={() => runCommand(commandById("project.add"))}>
              Add project
            </Button>
          )
        ) : !online ? (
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
            {offlineLinks?.sessions.map((id) => {
              const session = state?.sessions.find((s) => s.id === id);
              return (
                session && (
                  <Watch
                    key={id}
                    session={session}
                    target={{
                      ...offlineLinks,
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
        ) : (
          <ReviewBinding.Provider value={bind}>
            <Repository
              key={visit + "/" + key}
              view={view}
              connection={connection}
              redirect={redirect}
              navigation={navigation}
              remember={remember}
            />
          </ReviewBinding.Provider>
        )}
      </section>
    </ForgePicker.Provider>
  );
}

function Repository({
  remember,
  view,
  connection,
  navigation,
  redirect,
}: {
  redirect: (next: ForgeView) => void;
  view: ForgeView;
  remember: (links?: WatchLinks) => void;
  connection: ConnectionStatus;
  navigation: ForgeNavigation;
}) {
  const source = useSource();
  const [message, unavailable] = useState<string>();
  const picker = useContext(ForgePicker);
  const visit = viewVisit();
  const forge = useMemo(() => source.forge(view.project), [source, view.project]);
  const current = () =>
    visit === viewVisit() &&
    currentView(getHistory()) === view &&
    source.getConnection() === connection &&
    (forge.current?.() ?? true) &&
    (!source.forMachine || source.forMachine(view.machine) === source) &&
    !!source.getState()?.projects.some((p) => p.id === view.project && p.machine === view.machine);
  const [reads] = useState(() => new Set<() => void>());
  const memory = navigation.projectMemory(view.project, forge.current);
  if (message)
    return (
      <>
        {!view.item && picker}
        <p role="alert">
          <Revealed controls text={message} />
        </p>
      </>
    );
  return (
    <ForgeContext.Provider
      value={{
        reads,
        work: memory.work,
        view,
        current,
        forge,
        unavailable,
        redirect,
      }}
    >
      {view.item ? <Item remember={remember} /> : <List memory={memory.filters} />}
    </ForgeContext.Provider>
  );
}
