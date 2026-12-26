import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { GitHubSignInHost } from "../github";
import { MachineChoice } from "../machines/MachineChoice";
import {
  ready,
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type Project,
} from "../sessions";
import { closeAddProject, focusAfterClose, getOverlays, useOverlays } from "../shell/overlays";
import { Dialog } from "../ui/Dialog";
import { useAlsoOn } from "./also-on";
import { useOtherComputers } from "./AlsoOn";
import { bringTo } from "./bringing";
import { FindProject } from "./FindProject";
import { FolderDialog } from "./FolderDialog";
import { FollowedClone } from "./FollowedClone";
import { beginClone, goToProject } from "./followed-clones";
import { useOffersNewFolder, useOffersProjectPlaces, useOffersRepositories } from "./new-folder";
import { folderReason, NewFolderForm } from "./NewFolderForm";
import { useProjectPlaces } from "./project-places";
import { TrustStep } from "./TrustStep";
import { whenListed } from "./when-listed";

/** Each opening starts afresh. */
export function AddProjectDialog() {
  const { addOpening } = useOverlays();
  const [last, setLast] = useState(addOpening);
  if (addOpening !== undefined && addOpening !== last) setLast(addOpening);
  return <AddTarget key={addOpening ?? last} open={addOpening !== undefined} />;
}

function AddTarget({ open }: { open: boolean }) {
  const root = useSource();
  const state = useSourceState();
  const { addMachine, addPath } = useOverlays();
  const [machine, select] = useState(addMachine ?? state?.filter ?? "local");
  const [text, setText] = useState(addPath ?? "");
  const missing = machine !== "local" && !state?.machines.some((m) => m.id === machine);
  if (missing) select("local");
  const source = root.forMachine?.(missing ? "local" : machine) ?? root;
  return (
    <SourceProvider source={source}>
      <AddDialog
        key={source.routeKey}
        open={open}
        text={text}
        setText={setText}
        chooseMachine={addPath ? undefined : select}
      />
    </SourceProvider>
  );
}

type View =
  | { kind: "find" }
  | { kind: "new folder" }
  | { kind: "clone"; id: string; revision: number }
  | { kind: "trust"; project: string };

const noSubscription = () => () => {};
const none: readonly Project[] = [];

function AddDialog({
  open,
  text,
  setText,
  chooseMachine,
}: {
  open: boolean;
  text: string;
  setText: (text: string) => void;
  chooseMachine?: (machine: string) => void;
}) {
  const source = useSource();
  const live = ready(useConnection());
  const offersNew = useOffersNewFolder();
  const offersPlaces = useOffersProjectPlaces();
  const serverChooses = useOffersRepositories();
  const { addNewFolder, addOpening } = useOverlays();
  const [opening] = useState(addOpening);
  const [view, setView] = useState<View>(
    addNewFolder && offersNew ? { kind: "new folder" } : { kind: "find" },
  );
  const [isBusy, setIsBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [browses, setBrowses] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const alsoOn = useAlsoOn(useOtherComputers());
  const state = useSourceState();
  const all = state?.projects ?? none;
  const projects = all.filter(
    (project) => !source.forMachine || project.machine === source.machineId,
  );
  const places = useProjectPlaces(open && live, projects);

  const target = useSyncExternalStore(
    open ? source.subscribeClones : noSubscription,
    () => source.getClones().target,
  );
  const [owner, setOwner] = useState({ source, target });
  if (owner.source !== source && owner.source.routeKey === source.routeKey)
    setOwner({ source, target });
  const abandoned = source !== owner.source || target !== owner.target;
  useLayoutEffect(() => {
    if (abandoned && open) closeAddProject();
  }, [abandoned, open]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const isGone = () =>
    !mounted.current ||
    owner.target !== source.getClones().target ||
    getOverlays().addProject === null ||
    opening !== getOverlays().addOpening;

  async function attempt<T>(run: () => Promise<T>): Promise<T | undefined> {
    if (!live || isBusy) return undefined;
    setIsBusy(true);
    setProblem(null);
    const outcome = await run();
    if (isGone()) return undefined;
    setIsBusy(false);
    return outcome;
  }

  /** Asks about trust where there is something to trust, and else opens a new session there. */
  async function arrive(project: string) {
    setIsBusy(true);
    const listed = await whenListed(source, project);
    if (isGone()) return;
    if (offersPlaces && listed?.trust === "ask") {
      const reply = await source.holdsSomethingToTrust(project);
      if (isGone()) return;
      if (reply.ok && reply.value) {
        setIsBusy(false);
        return setView({ kind: "trust", project });
      }
    }
    goToProject(project, source);
  }

  function takeAdded(project: Project) {
    if (project.address !== undefined) bringTo(alsoOn.chosen, project);
    void arrive(project.id);
  }

  async function addFolder(path: string) {
    const outcome = await attempt(() => source.addProject(path));
    if (outcome?.ok) takeAdded(outcome.value);
    else if (outcome) setProblem(outcome.failure.message);
  }

  async function makeFolder(name: string) {
    const outcome = await attempt(() => source.createProject({ name }));
    if (outcome?.ok) void arrive(outcome.value.id);
    else if (outcome) setProblem(folderReason(outcome.failure, name, places.usual));
  }

  async function clone(url: string, name: string) {
    const begun = await attempt(async () => {
      if (serverChooses) return beginClone(source, { url });
      const home = await source.listFolder({ hidden: false });
      return home.ok ? beginClone(source, { url, name, parent: home.value.home }) : home;
    });
    if (!begun) return;
    if (!begun.ok) return setProblem(begun.failure.message);
    bringTo(alsoOn.chosen, { name, address: url });
    setView({ kind: "clone", id: begun.value, revision: source.getClones().revision });
  }

  if (abandoned) return null;
  const back = () => setView({ kind: "find" });
  const browser = (
    parent: string | undefined,
    choose: (path?: string) => void,
    focus: React.RefObject<HTMLButtonElement | null>,
  ) => (
    <FolderDialog
      open
      picker={{ title: "Choose where the folder goes", parent, choose, focus }}
      onClose={() => choose()}
    />
  );

  function content(): ReactNode {
    switch (view.kind) {
      case "find":
        return (
          <>
            {chooseMachine && (!live || (state?.machines.length ?? 0) > 1) && (
              <MachineChoice disabled={isBusy} onChoose={chooseMachine} />
            )}
            <FindProject
              field={field}
              text={text}
              setText={(next) => {
                setText(next);
                setProblem(null);
              }}
              places={places}
              projects={projects}
              problem={problem}
              disabled={!live || isBusy}
              onFolder={(path) => void addFolder(path)}
              onProject={(id) => goToProject(id, source)}
              onRepository={(url, name) => void clone(url, name)}
              onElsewhere={() => setBrowses(true)}
              {...(offersNew && {
                onNewFolder: () => setView({ kind: "new folder" }),
                onMake: (name: string) => void makeFolder(name),
              })}
            />
          </>
        );
      case "new folder":
        return (
          <NewFolderForm
            usual={places.usual}
            onMade={({ id }) => void arrive(id)}
            onBack={back}
            browser={browser}
          />
        );
      case "clone":
        return (
          <FollowedClone
            key={view.id}
            id={view.id}
            since={view.revision}
            onArrived={(project) => void arrive(project)}
            onAgain={(id) => setView({ kind: "clone", id, revision: source.getClones().revision })}
            onEnded={(why) => {
              back();
              setProblem(why ?? null);
            }}
          />
        );
      case "trust":
        return (
          <TrustStep project={view.project} onDecided={() => goToProject(view.project, source)} />
        );
    }
  }

  return (
    <Dialog
      title={view.kind === "trust" ? "Trust this folder?" : "Add folder"}
      size="large"
      open={open}
      onOpenChange={(next) => {
        if (!next && !isBusy) closeAddProject();
      }}
      initialFocus={view.kind === "find" ? field : undefined}
      finalFocus={focusAfterClose}
    >
      <GitHubSignInHost>
        <div className="flex flex-col gap-3 wrap-anywhere">{content()}</div>
      </GitHubSignInHost>
      {browses && (
        <FolderDialog
          open
          onClose={() => setBrowses(false)}
          onAdded={(project) => {
            setBrowses(false);
            takeAdded(project);
          }}
        />
      )}
    </Dialog>
  );
}
