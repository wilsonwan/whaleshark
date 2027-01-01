import { useOrderedFolders } from "../folder-pins";
import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { composerOf, focusComposer } from "../composer";
import { newSessionKey } from "../composer/drafts";
import { ConnectionNotice, useDesktop } from "../connection";
import { localMachine, useLinux } from "../desktop";
import { type GitSource, useGitSource } from "../git";
import { GitHubSignInHost, GitHubStep, usePlaces } from "../github";
import { GuideLink } from "../help";
import { closeStart, currentView, showView, useHistory } from "../history";
import { ConnectionDialog } from "../machines/ConnectionDialog";
import { useMachines } from "../machines/context";
import { chooseTarget, getMemory, memoryFor, pickedIn, remember } from "../new-session";
import { modeName } from "../permissions";
import { defaultPermissionMode } from "../settings";
import { useSavedSetting } from "../saved-settings";
import { SourceProvider, useConnection, useSource } from "../sessions";
import { AgentCards } from "../agents";
import { ReadyPage } from "../computer-ready";
import { addedIsShown, lacksLinux, useAddedComputer } from "../machines";
import { openSettings, useOverlays } from "../shell";
import { Button } from "../ui/Button";
import { DialogFrame } from "../ui/Dialog";
import { useStartAgent } from "./agent";
import { useChoice } from "./choice";
import { ComputerStep, type ServerStanding } from "./ComputerStep";
import { useGitFolders } from "./git-folders";
import { useGitHubAccount } from "./github";
import { LookStep } from "./LookStep";
import { NotificationStep } from "./NotificationStep";
import { PermissionStep } from "./PermissionStep";
import { finishGettingStarted } from "./progress";
import { ProjectStep } from "./ProjectStep";
import { StepBar } from "./StepBar";
import { countBehind, openingStep, positionAfter, stepIds, type StepId } from "./steps";

type GitFor = (machine: string) => GitSource;

/**
 * The first steps, over the view that was open. It shows while the history says so, and waits for
 * the settings window or the palette to close.
 */
export function GettingStarted({ gitFor }: { gitFor?: GitFor }) {
  const view = currentView(useHistory());
  const title = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);
  const resume = useRef<StepId | null>(null);
  useEffect(() => {
    if (view.kind !== "start" && view.kind !== "settings") resume.current = null;
  }, [view]);
  const { settings, palette, cleanup, ready } = useOverlays();
  const waits = settings !== null || palette || cleanup !== null || ready !== null;
  return (
    <DialogFrame
      aria-label="Getting started"
      open={view.kind === "start" && !waits}
      initialFocus={title}
      finalFocus={() => {
        if (waits) return false;
        const toComposer = started.current;
        started.current = false;
        return toComposer ? (composerOf(newSessionKey) ?? false) : true;
      }}
      className="top-1/2 left-1/2 h-[min(calc(var(--spacing)*165),calc(100dvh-48px))] w-160 max-w-[calc(100vw-48px)] -translate-1/2 max-[700px]:inset-0 max-[700px]:h-auto max-[700px]:w-auto max-[700px]:max-w-none max-[700px]:translate-none max-[700px]:rounded-none"
    >
      <Place
        resume={resume}
        all={view.kind === "start" && view.all === true}
        gitFor={gitFor}
        title={title}
        onStart={() => {
          started.current = true;
        }}
      />
    </DialogFrame>
  );
}

interface SheetProps {
  resume: RefObject<StepId | null>;
  all: boolean;
  gitFor?: GitFor;
  title: RefObject<HTMLHeadingElement | null>;
  /** Called before the sheet closes to start a session. */
  onStart: () => void;
}

function Place(props: SheetProps) {
  const root = useSource();
  const { machines } = useMachines();
  const { localServer, linux } = useDesktop();
  const { setup } = useLinux(linux);
  const [settingUp, setSettingUp] = useState(false);
  if (setup && !settingUp) setSettingUp(true);
  const others = machines.filter((machine) => machine.kind === "ssh");
  const noLinux = lacksLinux(machines);
  const stays = settingUp && others.length > 0;
  const client = localServer === false || (noLinux && !stays && others.length > 0);
  const machine = client ? others[0]?.id : localMachine;
  const source = (machine ? root.forMachine?.(machine) : undefined) ?? root;
  return (
    <SourceProvider source={source}>
      <GitHubSignInHost>
        <Content
          key={stays ? "stays" : "usual"}
          {...props}
          client={client}
          noLinux={noLinux}
          machine={machine}
        />
      </GitHubSignInHost>
    </SourceProvider>
  );
}

function useStanding(): ServerStanding {
  const connection = useConnection();
  if (connection.source === "sample") return "running";
  const { state } = connection;
  if (state.state === "connected") return connection.live ? "running" : "stopped";
  return state.state === "connecting" && !state.starting ? "checking" : "stopped";
}

/** For a computer that was added, its page takes the place of the steps, unless all were asked for. */
function Content(props: SheetProps & { client: boolean; noLinux: boolean; machine?: string }) {
  const { all, client, machine, title, onStart } = props;
  const isRunning = useStanding() === "running";
  const isJustAdded = useAddedComputer()?.machine === machine;
  const [showsAll] = useState(all);
  if (!client || machine === undefined || !isRunning || (showsAll && !isJustAdded))
    return <Sheet {...props} machine={machine} />;
  return (
    <ReadyPage
      machine={machine}
      from="start"
      title={title}
      onDone={() => {
        addedIsShown();
        onStart();
        leaveToNewSession();
      }}
    />
  );
}

/** Finishes Getting started and opens a new session. */
function leaveToNewSession() {
  finishGettingStarted();
  closeStart();
  showView({ kind: "new" });
  queueMicrotask(() => focusComposer(newSessionKey));
}

function Sheet({
  resume,
  all: allAtFirst,
  gitFor,
  title,
  onStart,
  client,
  noLinux,
  machine,
}: SheetProps & { client: boolean; noLinux: boolean; machine: string | undefined }) {
  const source = useSource();
  const { windowsServer } = useDesktop();
  const state = useOrderedFolders();
  const standing = useStanding();
  const running = standing === "running" && (!client || machine !== undefined);
  const [all] = useState(allAtFirst);
  const [withComputer] = useState(all || !running || !!windowsServer);
  const isOnlyComputer = client && !all;
  const steps = isOnlyComputer
    ? stepIds.filter((step) => step === "computer")
    : stepIds.filter((step) => withComputer || step !== "computer");
  const [position, setPosition] = useSavedSetting("gettingStarted.step");
  const agents = useStartAgent(machine ?? localMachine);
  const permission = useChoice(defaultPermissionMode);
  const here = (state?.projects ?? []).filter(
    (project) => !source.forMachine || project.machine === machine,
  );
  const projects = here.filter((row) => !row.archived && !row.withoutFolder);

  const met = (step: StepId) =>
    step === "computer"
      ? running
      : step === "agents"
        ? agents.ready || !agents.known
        : step !== "project" || projects.length > 0;
  const [chosen, open] = useState(() =>
    resume.current && steps.includes(resume.current) ? resume.current : null,
  );
  const step = chosen ?? openingStep(steps, position, met);
  if (chosen === null && (agents.known || !running)) open(step);
  const [furthest, setFurthest] = useState(0);
  const at = steps.indexOf(step);
  if (at > furthest) setFurthest(at);

  const waitingForPermission = step === "permissions" && (permission.saving || permission.failed);
  const behind = countBehind(steps, position);
  const isDone = (each: StepId) => steps.indexOf(each) < behind && met(each);
  const canOpen = (each: StepId) =>
    !waitingForPermission &&
    (all || steps.indexOf(each) <= Math.max(furthest, behind) || isDone(each));

  const shown = useRef(step);
  useEffect(() => {
    if (shown.current !== step) title.current?.focus();
    shown.current = step;
    resume.current = step;
  }, [step, title, resume]);

  const ownGit = useGitSource();
  const git = gitFor?.(machine ?? localMachine) ?? ownGit;
  const github = useGitHubAccount(git, step === "github" && running);
  const { computer, terminal } = usePlaces(machine);
  const titleId = useId();
  const [adding, setAdding] = useState(false);
  const gitFolders = useGitFolders(step === "project" && running, here);
  const [addingFolders, setAddingFolders] = useState(false);
  const [failures, setFailures] = useState<readonly string[]>([]);
  const sheetOpen = useRef(false);
  useEffect(() => {
    sheetOpen.current = true;
    return () => {
      sheetOpen.current = false;
    };
  }, []);

  const { ticked } = gitFolders;
  const last = at === steps.length - 1;
  const canStart = running && agents.chosen !== null && projects.length + ticked.length > 0;
  const blocked = last
    ? canStart
      ? null
      : "Start needs an agent that is ready and a folder."
    : step === "computer" && !running
      ? "Continue needs a server that runs."
      : step === "agents" && !agents.chosen
        ? "Continue needs an agent that is ready."
        : null;
  const skips =
    step === "github" &&
    (!running || !(github.reading.state === "checking" || github.reading.state === "signed-in"));

  function forward() {
    if (blocked || addingFolders || waitingForPermission) return;
    if (last && ticked.length > 0) return void addTicked();
    if (step === "agents" || last) agents.keep();
    setPosition(positionAfter(step, position));
    if (!last) return open(steps[at + 1]!);
    const { project: chosen } = memoryFor(machine ?? localMachine);
    start((projects.find(({ id }) => id === chosen) ?? projects[0])?.id);
  }

  async function addTicked() {
    setAddingFolders(true);
    setFailures([]);
    const added: string[] = [];
    const failed: string[] = [];
    for (const { path, name } of ticked) {
      const outcome = await source.addProject(path);
      if (outcome.ok) added.push(outcome.value.id);
      else failed.push(`${name} could not be added. ${outcome.failure.message}`);
    }
    if (!sheetOpen.current) return;
    setAddingFolders(false);
    setFailures(failed);
    if (failed.length > 0 || shown.current !== "project") return;
    agents.keep();
    setPosition(positionAfter("project", position));
    start(added[0]);
  }

  function start(project: string | undefined) {
    onStart();
    if (machine && project !== undefined) chooseTarget(machine, project);
    const memory = getMemory();
    const current = source.getState();
    const folder = current?.projects.find(({ id }) => id === project);
    const picked =
      pickedIn(memory, folder).model ?? folder?.startAgent ?? current?.settings?.newSessionAgent;
    if (agents.choice && picked?.agent !== agents.choice.agent) {
      const choice =
        folder?.startAgent?.agent === agents.choice.agent ? folder.startAgent : agents.choice;
      const { agent, model, thinkingLevel: level, fast } = choice;
      remember({ carried: { ...memory.carried, model: { agent, model, level, fast } } });
    }
    leaveToNewSession();
  }

  function body(): { title: string; sentence: string; content: ReactNode } {
    switch (step) {
      case "computer":
        return {
          title: client ? "Add a connection" : "Set up this computer",
          sentence: client
            ? "This computer runs no server of its own, so agents work on another one."
            : "Agents work in a server on this computer.",
          content: (
            <section
              aria-label={client ? "Add a connection" : "This computer"}
              className="flex flex-col gap-4"
            >
              <ComputerStep
                client={client}
                noLinux={noLinux}
                added={machine !== undefined}
                standing={standing}
                onAdd={() => setAdding(true)}
              />
              {adding && <ConnectionDialog others={0} onClose={() => setAdding(false)} />}
            </section>
          ),
        };
      case "agents":
        return {
          title: "Pick your agent",
          sentence: "New sessions start with this one. You can change it for each session.",
          content: agentCards(),
        };
      case "permissions":
        return {
          title: "How much may agents do without asking?",
          sentence: "For new sessions. You can change it later in Settings, under Sessions.",
          content: agents.chosen ? (
            <PermissionStep choice={permission} agent={agents.chosen} titleId={titleId} />
          ) : agents.known ? (
            <p className="text-muted">Get an agent ready first.</p>
          ) : (
            <Loading />
          ),
        };
      case "look":
        return {
          title: "Make it yours",
          sentence: "Change it any time in Settings.",
          content: <LookStep titleId={titleId} />,
        };
      case "github":
        return {
          title: "Connect GitHub",
          sentence: "For pull requests, checks and publishing. You can also do without it.",
          content: <GitHubStep reading={github.reading} place={terminal} check={github.check} />,
        };
      case "notifications":
        return {
          title: "Know when an agent needs you",
          sentence: "Whaleshark can tell you when an agent asks something, finishes or fails.",
          content: <NotificationStep />,
        };
      case "project":
        return {
          title: projects.length > 0 ? "Add a folder" : "Add your first folder",
          sentence: "Agents work in it. You can add more later.",
          content: (
            <ProjectStep
              projects={projects}
              machine={machine}
              computer={computer}
              choice={gitFolders}
              adding={addingFolders}
              failures={failures}
            />
          ),
        };
    }
  }

  function agentCards() {
    const { list } = agents;
    if (list.status === "failed")
      return (
        <div role="alert" className="flex flex-col items-start gap-3">
          <p className="wrap-anywhere">{list.message}</p>
          <Button onClick={agents.reload}>Try again</Button>
        </div>
      );
    if (!agents.known) return <Loading />;
    return (
      <>
        <AgentCards
          agents={agents.agents}
          list={list}
          place={computer}
          chosen={agents.chosen?.id ?? null}
          onChoose={agents.choose}
        />
        {agents.problem && (
          <p role="alert" className="text-small text-error whitespace-pre-line wrap-anywhere">
            {agents.problem}
          </p>
        )}
      </>
    );
  }

  const { title: heading, sentence, content } = body();
  const needsServer = step !== "computer" && step !== "look" && step !== "notifications";
  return (
    <div data-start-step={step} className="@container flex min-h-0 flex-1 flex-col">
      <header className="flex flex-col gap-5 px-6 pt-5 pb-4">
        {!isOnlyComputer && (
          <StepBar
            steps={steps}
            current={step}
            isDone={isDone}
            canOpen={canOpen}
            onOpen={(next) => open(next)}
          />
        )}
        <div className="flex flex-col gap-1">
          <h2 id={titleId} ref={title} tabIndex={-1} className="text-heading outline-none">
            {heading}
          </h2>
          <p className="text-muted">{sentence}</p>
        </div>
      </header>
      <div key={step} className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-6 py-2">
        {needsServer && !running ? (
          standing === "checking" ? (
            <Loading />
          ) : (
            <div className="-mx-2">
              <ConnectionNotice hasData={false} />
            </div>
          )
        ) : (
          content
        )}
        {windowsServer && (step === "computer" || !running) && (
          <div>
            <Button onClick={() => openSettings("windows", "Run the server in")}>
              Choose Windows or Linux in WSL
            </Button>
          </div>
        )}
      </div>
      <footer className="flex flex-col gap-2 px-6 pt-3 pb-5">
        {blocked && !isOnlyComputer && (
          <p id={`${titleId}-hint`} className="text-right text-small text-muted">
            {blocked}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <div className="mr-auto flex items-center gap-3">
            <Button
              variant="quiet"
              disabled={waitingForPermission}
              className="-ml-4"
              onClick={() => {
                finishGettingStarted();
                closeStart();
              }}
            >
              Set up later
            </Button>
            <span className="flex">
              <GuideLink page="docs/get-started.md">Read the guide</GuideLink>
            </span>
          </div>
          {step === "permissions" && permission.keep && !permission.saving && (
            <Button onClick={permission.keep}>
              {permission.value === undefined
                ? "Keep current permissions"
                : `Keep ${modeName(permission.value)}`}
            </Button>
          )}
          {at > 0 && (
            <Button disabled={waitingForPermission} onClick={() => open(steps[at - 1]!)}>
              Back
            </Button>
          )}
          {!isOnlyComputer && (
            <Button
              variant="primary"
              disabled={blocked !== null || addingFolders || waitingForPermission}
              focusableWhenDisabled
              aria-describedby={blocked ? `${titleId}-hint` : undefined}
              onClick={forward}
            >
              {last ? startLabel(ticked.length) : skips ? "Skip" : "Continue"}
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}

function startLabel(ticked: number) {
  if (ticked === 0) return "Start";
  return ticked === 1 ? "Add it and start" : "Add them and start";
}

function Loading() {
  return (
    <p role="status" className="text-muted">
      Loading…
    </p>
  );
}
