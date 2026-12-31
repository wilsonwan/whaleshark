import { dropMissingBrowserMarks } from "./browser";
import { createForgeNavigation, setForgeNavigation, type ForgeNavigation } from "./forge";
import type { Workspace } from "./machines/workspace";
import { SpeechSourcesContext } from "./dictation/place";
import { finishOngoing } from "./dictation";
import { DictationProvider } from "./dictation/source";
import {
  ready,
  entryNamed,
  splitId,
  SessionFeedback,
  SourceProvider,
  type SessionSource,
  type SourceChange,
  type SourceState,
  defaultMachine,
  returnToOpenPlace,
} from "./sessions";
import { TerminalProvider, type TerminalSource } from "./terminals";
import { CSPProvider } from "@base-ui/react/csp-provider";
import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore, useState } from "react";
import { setInDesktopApp } from "./commands";
import { useGlobalShortcuts } from "./commands/keyboard";
import { forgetBoxes, OfferedPrompt, sendUnsent, useFinishBeforeClosing } from "./composer";
import { dropSessionDrafts, dropMissingDrafts, followDrafts, machineOf } from "./composer/drafts";
import { SetupProvider } from "./connection";
import { backgroundOf, startupDesktop, type Desktop } from "./desktop/desktop";
import { dropMissingCommitDrafts } from "./git/drafts";
import { DeviceProvider, DeviceWindow, moveDevicesOut } from "./devices";
import { FilesProvider, type FilesSource } from "./files";
import { GitProvider, type GitSource } from "./git/source";
import {
  currentView,
  dropMissingViews,
  getHistory,
  workingView,
  subscribeHistory,
  useHistory,
} from "./history/history";
import { FirstTalkSheet } from "./first-talk";
import { GitHubSignInHost } from "./github";
import { useMouseHistoryButtons } from "./history/mouse";
import { PromptDialog } from "./machines/PromptDialog";
import { MachinesProvider } from "./machines/context";
import { keepConversations } from "./machines/memory";
import { connectionTo, isConnected } from "./machines";
import { createMachinesStore } from "./machines/store";
import { Notifications } from "./notifications";
import { GuestsProvider, ShareDialogs } from "./guests";
import { HubProvider, LinkedProvider } from "./hub";
import { AccessCards, ChangedKey, OtherComputersProvider } from "./other-computers";
import { PhonesAfterUpdate } from "./phones";
import { QuitHint, useQuitKeyChoice } from "./quit-key";
import { CommandPalette } from "./palette/CommandPalette";
import { useNewMachine } from "./new-session/memory";
import { abandonStart } from "./new-session/start";
import { ComputerReady } from "./computer-ready";
import {
  CliDialog,
  BringingFollower,
  CloneFollower,
  UnusedProjectSettings,
  useFolderDrop,
} from "./projects";
import { AddProjectDialog } from "./projects/AddProjectDialog";
import { LastVisited } from "./last-visited";
import { noteVisits, threadSession } from "./sessions";
import { setCommandSource } from "./sessions/current";
import { ownScope, useScopeChoice } from "./settings/scope";
import { ThemeEditorHost } from "./settings/ThemeEditor";
import { SettingsWindow } from "./settings/SettingsWindow";
import { ReadAloudProvider, deviceSpeech, createPlayer, webAudioOutput } from "./read-aloud";
import { finishGettingStarted, useLinuxSetupGate, useStartGate } from "./start";
import { CleanupOverlay } from "./worktrees/CleanupDialog";
import { closeFirstTalk, useOverlays } from "./shell/overlays";
import { CrashBoundary } from "./shell/CrashBoundary";
import { showToolsTab } from "./shell";
import { Shell } from "./shell/Shell";
import { TooltipProvider } from "./ui/Tooltip";

function removedProjectOf(
  before: SourceState | undefined,
  change: SourceChange | undefined,
  session: string | undefined,
): string | undefined {
  const project = before?.sessions.find((row) => row.id === session)?.project;
  if (project === undefined || !change?.removedOnServer?.includes(project)) return undefined;
  return before?.projects.find((row) => row.id === project)?.name;
}

function useAppNotice(
  source: SessionSource,
  forge: ForgeNavigation,
  desktop: Desktop,
  open: string,
) {
  const [notice, setNotice] = useState<string>();
  useFolderDrop(desktop, source, open, setNotice);
  useEffect(() => {
    let before = source.getState();
    const sessionsOf = new Map<string, ReadonlySet<string>>();
    const drop = (change?: SourceChange) => {
      const state = source.getState();
      for (const session of change?.deletedSessions ?? []) {
        const machine = source.forMachine
          ? splitId(session)?.machine
          : machineOf(source.getConnection());
        if (machine) dropSessionDrafts(machine, session);
      }
      const ids = new Set(state?.sessions.map((session) => session.id));
      const view = currentView(getHistory());
      const shown = view.kind === "session" ? view.id : undefined;
      const removedProject = removedProjectOf(before, change, shown);
      if (shown !== undefined && !ids.has(shown) && removedProject)
        setNotice(`The folder ${removedProject} was removed from Whaleshark`);
      else if (source.forMachine && view.kind === "session" && !ids.has(view.id)) {
        const id = splitId(view.id)?.machine;
        const machine = before?.machines.find((m) => m.id === id);
        if (machine && change?.retired?.includes(machine.id))
          setNotice(machine.name + " was disconnected");
      }
      const previous = before;
      before = state;
      const projects = new Set(
        state?.projects.filter((p) => !change?.retired?.includes(p.machine)).map((p) => p.id),
      );
      for (const id of change?.removedProjects ?? []) projects.delete(id);
      forge.prune((id) => projects.has(id));
      dropMissingViews(
        (id) => ids.has(id),
        (view) =>
          view.kind === "project"
            ? !!entryNamed(
                (state?.projects ?? []).filter(({ id }) => projects.has(id)),
                view.id,
              )
            : !view.project || projects.has(view.project),
      );
      if (!state) return;
      if (source.forMachine) {
        for (const row of state.machines)
          if (ready(row.connection)) dropMissingDrafts(row.id, ids, projects);
        const exists = (id: string) => {
          const machine = splitId(id)?.machine;
          const row = state.machines.find((row) => row.id === machine);
          if (!row || change?.deletedSessions?.includes(id)) return false;
          const prior = previous?.machines.find((row) => row.id === machine);
          if (prior?.serverId && row.serverId && prior.serverId !== row.serverId) return false;
          if (ids.has(id)) return true;
          if (row.connection.source === "sample") return !ready(row.connection);
          if (ready(row.connection) && (!prior || !ready(prior.connection))) {
            const release = source.showReference(id, () => release());
          }
          return true;
        };
        dropMissingCommitDrafts(exists);
        dropMissingBrowserMarks(exists);
        return;
      }
      const status = source.getConnection();
      if (status.source === "server" && status.state.machine === null) return;
      sessionsOf.set(machineOf(status), ids);
      const exists = (id: string) => [...sessionsOf.values()].some((known) => known.has(id));
      if (ready(status)) dropMissingDrafts(machineOf(status), ids, projects);
      dropMissingCommitDrafts(exists);
      dropMissingBrowserMarks(exists);
    };
    const stops = [source.subscribe(drop), source.subscribeConnection(() => drop())];
    drop();
    return () => {
      for (const stop of stops) stop();
    };
  }, [source, forge]);
  return notice ? (
    <div role="alert" className="fixed bottom-3 left-3 z-50 rounded-card bg-fill-strong p-3">
      {notice}{" "}
      <button type="button" onClick={() => setNotice(undefined)}>
        Dismiss
      </button>
    </div>
  ) : null;
}

function useRetainHistory(source: SessionSource, forge: ForgeNavigation) {
  useEffect(() => {
    const retain = () => {
      forge.record();
      const ids = getHistory().views.flatMap((view) => {
        if (view.kind === "session") return [view.id];
        return (view.kind === "mission" && threadSession(source, view)) || [];
      });
      source.retain([...new Set(ids)]);
    };
    retain();
    return subscribeHistory(retain);
  }, [source, forge]);
}

type AppProps = Parameters<typeof AppContent>[0];

export function App(props: AppProps) {
  const { quitKey } = props.desktop ?? startupDesktop;
  useQuitKeyChoice(quitKey);
  return (
    <>
      <CrashBoundary>
        <AppContent {...props} />
      </CrashBoundary>
      {quitKey && <QuitHint quitKey={quitKey} />}
    </>
  );
}

function AppContent({
  desktop = startupDesktop,
  source,
  git,
  files,
  terminals,
  workspace,
  forge: provided,
}: {
  workspace?: Workspace;
  forge?: ForgeNavigation;
  desktop?: Desktop;
  source: SessionSource;
  git: GitSource;
  files?: FilesSource;
  terminals?: TerminalSource;
}) {
  useGlobalShortcuts();
  useLayoutEffect(() => setInDesktopApp(desktop), [desktop]);
  useEffect(noteVisits, []);
  useMouseHistoryButtons();
  const forge = useMemo(() => provided ?? createForgeNavigation(source), [provided, source]);
  const state = useSyncExternalStore(source.subscribe, source.getState, source.getState);
  const history = useHistory();
  const view = workingView(history);
  const target = defaultMachine(state?.filter, state?.machines);
  const newTarget = useNewMachine();
  const open =
    view.kind === "webhooks" ||
    view.kind === "schedules" ||
    view.kind === "mission" ||
    (view.kind === "forge" && view.machine)
      ? view.machine
      : (view.kind === "session" && splitId(view.id)?.machine) || newTarget;
  const notice = useAppNotice(source, forge, desktop, open);
  const sessionSource = source.forMachine?.(open) ?? source;
  const { wordList } = useOverlays();
  const settingsScope = ownScope(useScopeChoice(), state?.machines ?? []);
  const settingsTarget = wordList?.machine ?? settingsScope;
  const settingsSource = source.forMachine?.(settingsTarget) ?? source;
  const active = workspace?.tools.get(open) ?? workspace?.fallback;
  const settings = workspace?.tools.get(settingsTarget) ?? workspace?.fallback;
  const speechSources = useMemo(
    () => (workspace ? (id: string) => workspace.tools.get(id)?.dictation : null),
    [workspace],
  );
  useRetainHistory(source, forge);
  useStartGate(source);
  useLinuxSetupGate(desktop?.linux);
  const readAloud = useMemo(() => {
    const sourceFor = (computer: string) => {
      const reached = connectionTo(computer, workspace?.store.get().machines ?? [], isConnected);
      return workspace?.tools.get(reached?.id ?? computer)?.readAloud;
    };
    return {
      sourceFor,
      player: createPlayer({ sourceFor, output: webAudioOutput, speech: deviceSpeech }),
    };
  }, [workspace]);
  useEffect(() => () => readAloud.player.stop(), [readAloud]);
  const background = backgroundOf(desktop);
  useEffect(
    () =>
      background?.onClosed(() => {
        closeFirstTalk();
        void finishOngoing();
        readAloud.player.stop();
        moveDevicesOut(null);
      }),
    [background, readAloud],
  );
  useEffect(() => keepConversations(source), [source]);
  useEffect(() => returnToOpenPlace(source), [source]);
  useEffect(followDrafts, []);
  useEffect(() => sendUnsent(source), [source]);
  useEffect(() => forgetBoxes, []);
  const editor = useRef<(() => boolean) | null>(null);
  useFinishBeforeClosing(desktop.window, editor);
  useEffect(() => {
    if (desktop.window) return;
    window.addEventListener("beforeunload", forge.beforeUnload);
    return () => window.removeEventListener("beforeunload", forge.beforeUnload);
  }, [desktop.window, forge]);
  const part = desktop.server ? desktop.machines : undefined;
  const machines = useMemo(
    () => workspace?.store ?? (part ? createMachinesStore(part) : null),
    [part, workspace],
  );
  useEffect(() => machines?.start(), [machines]);
  useLayoutEffect(() => {
    setForgeNavigation(forge);
    setCommandSource(source);
    return () => {
      setForgeNavigation(null);
      setCommandSource(null);
      abandonStart();
    };
  }, [source, machines, forge]);
  return (
    <CSPProvider disableStyleElements>
      <ReadAloudProvider value={readAloud}>
        <SpeechSourcesContext.Provider value={speechSources}>
          <SourceProvider source={source}>
            <MachinesProvider store={machines}>
              <OtherComputersProvider value={workspace?.others}>
                <HubProvider value={workspace?.hub}>
                  <LinkedProvider value={workspace?.linked}>
                    <GuestsProvider value={workspace?.guests}>
                      <GitProvider source={active?.git ?? git}>
                        <TooltipProvider>
                          <ThemeEditorHost guard={editor} desktop={desktop.window}>
                            <SetupProvider desktop={desktop}>
                              <GitHubSignInHost>
                                <SourceProvider source={sessionSource}>
                                  <FilesProvider source={active?.files ?? files}>
                                    <TerminalProvider source={active?.terminals ?? terminals}>
                                      <DeviceProvider source={active?.devices}>
                                        <Voice source={active?.dictation}>
                                          <Shell
                                            settings={
                                              <SourceProvider source={settingsSource}>
                                                <Voice source={settings?.dictation}>
                                                  <SettingsWindow inUse={open} />
                                                </Voice>
                                              </SourceProvider>
                                            }
                                            gitFor={(machine) =>
                                              workspace
                                                ? (
                                                    workspace.tools.get(machine) ??
                                                    workspace.fallback
                                                  ).git
                                                : git
                                            }
                                            forge={forge}
                                            directory={source}
                                            desktopWindow={desktop.window}
                                            pages={desktop.pages}
                                          />
                                          <FirstTalkSheet />
                                        </Voice>
                                      </DeviceProvider>
                                    </TerminalProvider>
                                  </FilesProvider>
                                </SourceProvider>
                                <DeviceWindow
                                  devicesOf={(machine) =>
                                    (workspace?.tools.get(machine) ?? workspace?.fallback)?.devices
                                  }
                                  showTab={() => showToolsTab("device")}
                                />
                                <CommandPalette />
                                <SessionFeedback />
                                <LastVisited />
                                <SourceProvider source={source.forMachine?.(target) ?? source}>
                                  <CleanupOverlay />
                                </SourceProvider>
                                <AddProjectDialog />
                                <CliDialog />
                                <ComputerReady onFirst={finishGettingStarted} />
                                <OfferedPrompt />
                                <CloneFollower />
                                <BringingFollower />
                                <UnusedProjectSettings />
                                <PhonesAfterUpdate />
                                <ShareDialogs />
                              </GitHubSignInHost>
                            </SetupProvider>
                            {notice}
                            <AccessCards />
                            <ChangedKey />
                            {desktop.notifications && (
                              <Notifications desktop={desktop.notifications} machines={machines} />
                            )}
                            {machines && desktop.prompts ? (
                              <PromptDialog prompts={desktop.prompts} />
                            ) : null}
                          </ThemeEditorHost>
                        </TooltipProvider>
                      </GitProvider>
                    </GuestsProvider>
                  </LinkedProvider>
                </HubProvider>
              </OtherComputersProvider>
            </MachinesProvider>
          </SourceProvider>
        </SpeechSourcesContext.Provider>
      </ReadAloudProvider>
    </CSPProvider>
  );
}

function Voice({
  source,
  children,
}: {
  source?: import("./dictation/source").DictationSource;
  children: React.ReactNode;
}) {
  return source ? <DictationProvider source={source}>{children}</DictationProvider> : children;
}
