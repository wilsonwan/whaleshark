import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { NoCommit } from "@whaleshark/protocol";
import { GitHubSignInHost } from "../github";
import { MachineChoice } from "../machines/MachineChoice";
import {
  ready,
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type MadeProject,
  type Project,
} from "../sessions";
import { closeAddProject, focusAfterClose, getOverlays, useOverlays } from "../shell/overlays";
import { Dialog } from "../ui/Dialog";
import { useAlsoOn } from "./also-on";
import { useOtherComputers } from "./AlsoOn";
import { bringTo } from "./bringing";
import { FindProject } from "./FindProject";
import { FirstCommitStep } from "./FirstCommitStep";
import { FolderDialog } from "./FolderDialog";
import { writeDuringClone } from "./incoming";
import { FollowedClone } from "./FollowedClone";
import { cloneRepository, goToProject } from "./followed-clones";
import { useOffersNewFolder, useOffersProjectPlaces, useOffersRepositories } from "./new-folder";
import type { MakesFolder } from "./make-folder";
import { NewFolderForm } from "./NewFolderForm";
import { useProjectPlaces } from "./project-places";
import { TrustStep } from "./TrustStep";
import { asksForTrust } from "./when-listed";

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

/** Gets the folder in place of a new session there. */
interface Taker {
  onFolder: (project: string) => void;
  /** A repository that is being cloned, which the dialog does not wait for. */
  onClone: (id: string, name: string) => void;
  onClose: () => void;
  finalFocus: () => HTMLElement | boolean;
}

/** The same dialog for a form, on the computer whose source is in use. It stands inside the form. */
export function AddFolderDialog(taker: Taker) {
  const [text, setText] = useState("");
  return <AddDialog open text={text} setText={setText} taker={taker} />;
}

type View =
  | { kind: "find" }
  | { kind: "new folder" }
  | { kind: "clone"; id: string; revision: number }
  | { kind: "no commit"; project: string; noCommit: NoCommit }
  | { kind: "trust"; project: string };

const titles: Partial<Record<View["kind"], string>> = {
  "no commit": "No first commit yet",
  trust: "Trust this folder?",
};

const noSubscription = () => () => {};
const none: readonly Project[] = [];

function AddDialog({
  open,
  text,
  setText,
  chooseMachine,
  taker,
}: {
  open: boolean;
  text: string;
  setText: (text: string) => void;
  chooseMachine?: (machine: string) => void;
  taker?: Taker;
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
  const close = taker?.onClose ?? closeAddProject;
  const finish = (project: string) =>
    taker ? taker.onFolder(project) : goToProject(project, source);
  const field = useRef<HTMLInputElement>(null);
  const latestText = useRef(text);
  useLayoutEffect(() => {
    latestText.current = text;
  }, [text]);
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
  const leave = useEffectEvent(close);
  useLayoutEffect(() => {
    if (abandoned && open) leave();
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
    (!taker && (getOverlays().addProject === null || opening !== getOverlays().addOpening));

  async function attempt<T>(run: () => Promise<T>): Promise<T | undefined> {
    if (!live || isBusy) return undefined;
    setIsBusy(true);
    setProblem(null);
    const outcome = await run();
    if (isGone()) return undefined;
    setIsBusy(false);
    return outcome;
  }

  /** Asks about trust where there is something to trust, and else goes on with the folder. */
  async function arrive(project: string) {
    setIsBusy(true);
    const asks = await asksForTrust(source, project, offersPlaces);
    if (isGone()) return;
    if (asks) {
      setIsBusy(false);
      return setView({ kind: "trust", project });
    }
    finish(project);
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

  function takeMade({ project, noCommit }: MadeProject) {
    if (noCommit) setView({ kind: "no commit", project: project.id, noCommit });
    else void arrive(project.id);
  }

  async function makeFolder(make: MakesFolder["make"]) {
    const outcome = await attempt(make);
    if (outcome?.ok) takeMade(outcome.value);
    else if (outcome && latestText.current === text) setProblem(outcome.failure.message);
  }

  async function clone(url: string, name: string) {
    const from = getOverlays().addProject;
    const incoming = !taker && (from === "elsewhere" || from === "projects");
    const begun = await attempt(() =>
      cloneRepository(source, { url, name }, { serverChooses, isForForm: !!taker, incoming }),
    );
    if (!begun) return;
    if (!begun.ok) return setProblem(begun.failure.message);
    bringTo(alsoOn.chosen, { name, address: url });
    if (taker) return taker.onClone(begun.value, name);
    if (incoming) return writeDuringClone(source, begun.value, name);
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
              forNewSession={!taker}
              problem={problem}
              disabled={!live || isBusy}
              onFolder={(path) => void addFolder(path)}
              onProject={finish}
              onRepository={(url, name) => void clone(url, name)}
              onElsewhere={() => setBrowses(true)}
              {...(offersNew && {
                onNewFolder: () => setView({ kind: "new folder" }),
                onMake: (make: MakesFolder["make"]) => void makeFolder(make),
              })}
            />
          </>
        );
      case "new folder":
        return (
          <NewFolderForm usual={places.usual} onMade={takeMade} onBack={back} browser={browser} />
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
      case "no commit":
        return (
          <FirstCommitStep
            noCommit={view.noCommit}
            disabled={isBusy}
            onGoOn={() => void arrive(view.project)}
          />
        );
      case "trust":
        return <TrustStep project={view.project} onDecided={() => finish(view.project)} />;
    }
  }

  return (
    <Dialog
      title={titles[view.kind] ?? "Add folder"}
      size="large"
      open={open}
      onOpenChange={(next) => {
        if (!next && !isBusy) close();
      }}
      initialFocus={view.kind === "find" ? field : undefined}
      finalFocus={taker?.finalFocus ?? focusAfterClose}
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
