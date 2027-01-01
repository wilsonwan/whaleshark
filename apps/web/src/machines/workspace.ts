import {
  webhooksFeature,
  sessionMoveFeature,
  moveHistoryFeature,
  moveProposalsFeature,
  moveSettingsFeature,
  fileViewsFeature,
  gitFoldersFeature,
  gitCommitsFeature,
  gitBranchReviewFeature,
  gitCommitLookupFeature,
  gitWhitespaceOnlyFeature,
  gitSwitchFeature,
  gitCreateBranchFeature,
  projectPlacesFeature,
  projectRelocationFeature,
  sessionFolderMoveFeature,
  projectChoicesFeature,
  folderCustomIconsFeature,
  folderCommandsFeature,
  repositoryDefaultsFeature,
  worktreeArchiveCommandFeature,
  folderPinsFeature,
  folderOrderFeature,
  folderArchiveFeature,
  gitHubRepositoriesFeature,
  newFolderFeature,
  firstCommitFeature,
  noFolderFeature,
  sharedProjectsFeature,
  sessionSearchFeature,
  goOnFeature,
  keepRunsFeature,
  manualWakeFeature,
  suggestNameFeature,
  deleteSessionFeature,
  privateFilesFeature,
  deleteSessionWorktreeFeature,
  sayInsteadFeature,
  usageChoiceFeature,
  gitAutoPullFeature,
  gitTextRulesFeature,
  sessionTitleInstructionsFeature,
} from "@whaleshark/protocol";
import { sampleBrowser } from "../browser/mock";
import type { Desktop } from "../desktop/desktop";
import { unavailableServer, type MachineState } from "../desktop/server";
import { retireCloudRequests } from "../dictation/cloud-actions";
import { createDeviceServerSource, type DeviceSource } from "../devices";
import { createDictationServerSource } from "../dictation/server-source";
import { createMockReadAloud } from "../read-aloud/mock";
import { createReadAloudServerSource, type ReadAloudSource } from "../read-aloud";
import { chooseDictationSource } from "../dictation/choose";
import { createMockDictationSource, intervalTicker } from "../dictation/mock-source";
import type { DictationSource } from "../dictation/source";
import { createMockFilesSource, sampleFolder, sampleFilePaths } from "../files/mock-source";
import { createFilesServerSource, type FilesSource } from "../files";
import { createMockGitSource } from "../git/mock-source";
import { sampleGitRepositories } from "../git/sample-repositories";
import { createGitServerSource } from "../git/server-source";
import type { GitSource } from "../git/source";
import { createGuestLinks } from "../guests";
import { createHubChoice, createHubComputers, createLinkedComputers } from "../hub";
import { createComputerList, createOtherComputers } from "../other-computers";
import { followSettings, inStepWith, ownKept, readSavedSetting } from "../saved-settings";
import {
  ready,
  type ConnectionStatus,
  type SessionSource,
  failed,
  appFailures,
  type Outcome,
  mockNetwork,
  missingMachine,
  splitId,
} from "../sessions";
import { mergedSource } from "../sessions/merged-source";
import { createMockSource } from "../sessions/mock";
import { sampleSet } from "../sessions/sample";
import { createServerSource } from "../sessions/server-source";
import { createMockTerminalSource } from "../terminals/mock-source";
import { createTerminalServerSource, type TerminalSource } from "../terminals";
import type { DesktopMachines, MachineSummary } from "./interface";
import { createMachinesStore } from "./store";

export interface Tools {
  git: GitSource;
  files: FilesSource;
  terminals: TerminalSource;
  /** Absent where no real server is behind the tools. */
  devices?: DeviceSource;
  dictation: DictationSource;
  readAloud: ReadAloudSource;
}

function sampleConnection(id: string, name: string): MachineState {
  return {
    state: "connected",
    machine: id,
    socket: "",
    connection: 1,
    server: { name, version: "" },
    features: [
      webhooksFeature,
      fileViewsFeature,
      goOnFeature,
      keepRunsFeature,
      manualWakeFeature,
      suggestNameFeature,
      deleteSessionFeature,
      privateFilesFeature,
      deleteSessionWorktreeFeature,
      sessionMoveFeature,
      moveHistoryFeature,
      moveProposalsFeature,
      moveSettingsFeature,
      sayInsteadFeature,
      usageChoiceFeature,
      gitAutoPullFeature,
      gitTextRulesFeature,
      sessionTitleInstructionsFeature,
      newFolderFeature,
      firstCommitFeature,
      noFolderFeature,
      gitFoldersFeature,
      gitCommitsFeature,
      gitBranchReviewFeature,
      gitCommitLookupFeature,
      gitWhitespaceOnlyFeature,
      gitSwitchFeature,
      gitCreateBranchFeature,
      projectPlacesFeature,
      projectRelocationFeature,
      sessionFolderMoveFeature,
      projectChoicesFeature,
      folderCustomIconsFeature,
      folderCommandsFeature,
      repositoryDefaultsFeature,
      worktreeArchiveCommandFeature,
      folderPinsFeature,
      folderOrderFeature,
      folderArchiveFeature,
      gitHubRepositoriesFeature,
      sharedProjectsFeature,
      sessionSearchFeature,
    ],
    protocol: 1,
  };
}

function sampleMachines(desktopServer?: Desktop["server"], client = false) {
  let rows: MachineSummary[] = ["workstation", "build-linux", "vps-eu"].map((name, i) => {
    const id = ["local", "000000000001", "000000000002"][i]!;
    const state: MachineState =
      i === 2
        ? {
            state: "unavailable",
            machine: id,
            socket: "",
            message: "Reconnecting",
            connectedBefore: true,
          }
        : sampleConnection(id, name);
    return {
      id,
      ...(desktopServer ? {} : { serverId: "00000000-0000-4000-8000-00000000000" + i }),
      kind: i ? "ssh" : "local",
      name,
      active: true,
      state,
    };
  });
  if (client) rows = [];
  else if (desktopServer) rows = rows.slice(0, 1);
  const listeners = new Set<(list: MachineSummary[]) => void>();
  const unavailable = async () => ({ ok: false as const, message: "Sample data" });
  const desktop: DesktopMachines = {
    list: async () => rows,
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    choose(id) {
      rows = rows.map((row) => ({ ...row, selection: row.id === id ? 1 : undefined }));
      for (const listener of listeners) listener(rows);
    },
    chosen: async () => rows.find((row) => row.selection)?.id ?? null,
    server: (id) => desktopServer ?? unavailableServer(id),
    save: unavailable,
    remove: unavailable,
    connect() {},
    disconnect() {},
    retry(id) {
      rows = rows.map((row) =>
        row.id === id ? { ...row, state: sampleConnection(id, row.name) } : row,
      );
      for (const listener of listeners) listener(rows);
    },
    describe: async () => ({ error: "Sample data" }),
    reached: async () => undefined,
    storeProblem: async () => null,
  };
  return desktop;
}

function samplePart(
  network: ReturnType<typeof mockNetwork>,
  row: MachineSummary,
  store: ReturnType<typeof createMachinesStore>,
) {
  const index = store.get().machines.indexOf(row);
  const sample = sampleSet(Date.now(), row.name);
  const linkedSessions = new Set(["s01", "s02", "s05", "s06", "s09", "s11", "s20"]);
  const sessions = sample.sessions.filter(
    ({ id }, i) => (linkedSessions.has(id) ? 1 : i % 3) === index,
  );
  const projects = sample.projects.filter((p) => sessions.some((s) => s.project === p.id));
  const ids = new Set(sessions.map((s) => s.id));
  const scripts = sample.scripts?.filter((script) => ids.has(script.session));
  const timelines = Object.fromEntries(
    Object.entries(sample.timelines ?? {}).filter(([id]) => ids.has(id)),
  );
  const queues = Object.fromEntries(
    Object.entries(sample.queues ?? {}).filter(([id]) => ids.has(id)),
  );
  const folder = sampleFolder();
  const source = createMockSource(
    { ...sample, sessions, projects, scripts, timelines, queues },
    {
      webhookHub: index === 0,
      computer: { network, id: row.serverId!, name: row.name },
      filePaths: sampleFilePaths(folder),
      forgeLinksByNumber: true,
    },
  );
  let status: Extract<ConnectionStatus, { source: "server" }> = {
    source: "server",
    state: row.state,
    machine: row.name,
    live: row.state.state === "connected",
    tooOld: false,
  };
  source.getConnection = () => status;
  source.subscribeConnection = (listener) =>
    store.subscribe(() => {
      const state = store.get().machines.find((machine) => machine.id === row.id)?.state;
      if (!state || state === status.state) return;
      status = { ...status, state, live: state.state === "connected" };
      listener();
    });
  const git = createMockGitSource({
    onPullRequest: source.setGitLink,
    repositories: sampleGitRepositories(sessions.map((s) => s.id)),
  });
  for (const { id, worktree } of sessions)
    if (worktree)
      git.edit(id, (repo) => {
        repo.branch = worktree.branch;
      });
  const move = source.moveToWorktree;
  source.moveToWorktree = async (id, branch) => {
    const outcome = await move(id, branch);
    if (outcome.ok && ids.has(id)) {
      const details = await source.worktreeDetails(id);
      if (details.ok)
        git.edit(id, (repo) => {
          repo.folder = repo.root = details.value.sessionFolder;
          repo.branch = details.value.branch;
          repo.upstream = null;
          repo.pullRequest = null;
        });
    }
    return outcome;
  };
  const terminals = createMockTerminalSource(
    source,
    !ids.has("s01")
      ? []
      : [
          {
            id: "sample-agent",
            target: { session: "s01" },
            folder: projects[0]!.path,
            name: "Terminal 1",
            startedBy: "agent",
            agentInputAt: null,
            createdAt: Date.now(),
            cols: 80,
            rows: 24,
            offset: 0,
            title: null,
            state: "running",
          },
        ],
  );
  return {
    source,
    git,
    terminals,
    files: createMockFilesSource(folder),
    dictation: createMockDictationSource({ ticker: intervalTicker(400) }),
    readAloud: createMockReadAloud(),
  };
}

function bindTools(machine: string, tools: Tools, source: SessionSource): Tools {
  const { git, files } = tools;
  async function call<T>(
    whole: string,
    run: (id: string) => Promise<Outcome<T>>,
  ): Promise<Outcome<T>> {
    const target = splitId(whole);
    if (!target || target.machine !== machine) return failed(missingMachine);
    if (!ready(source.getConnection())) return failed(appFailures.not_connected);
    return run(target.id);
  }
  return {
    terminals: tools.terminals,
    devices: tools.devices,
    dictation: tools.dictation,
    readAloud: tools.readAloud,
    git: {
      ...git,
      machine: () => machine,
      connection: () => {
        const status = source.getConnection();
        if (!ready(status)) return null;
        return status.source === "server" && status.state.state === "connected"
          ? status.state.connection
          : git.connection();
      },
      subscribeConnection: source.subscribeConnection,
      account: (refresh) =>
        ready(source.getConnection())
          ? git.account(refresh)
          : Promise.resolve(failed(appFailures.not_connected)),
      status: (id, after) => call(id, (key) => git.status(key, after)),
      diff: (id, request) => call(id, (key) => git.diff(key, request)),
      commits: (id, ...args) => call(id, (key) => git.commits(key, ...args)),
      baseFiles: (id, ...args) => call(id, (key) => git.baseFiles(key, ...args)),
      turnChanges:
        git.turnChanges && ((id, turn) => call(id, (key) => git.turnChanges!(key, turn))),
      turnDiff:
        git.turnDiff && ((id, turn, path) => call(id, (key) => git.turnDiff!(key, turn, path))),
      whitespaceOnly: (id, of) => call(id, (key) => git.whitespaceOnly(key, of)),
      stage: (id, change) => call(id, (key) => git.stage(key, change)),
      unstage: (id, change) => call(id, (key) => git.unstage(key, change)),
      writeMessage: (id, staged) => call(id, (key) => git.writeMessage(key, staged)),
      branches: (id, ...args) => call(id, (key) => git.branches(key, ...args)),
      switchBranch: (id, branch) => call(id, (key) => git.switchBranch(key, branch)),
      startBranch: (id, hint) => call(id, (key) => git.startBranch(key, hint)),
      commit: (id, ...args) => call(id, (key) => git.commit(key, ...args)),
      fetch: (id, run) => call(id, (key) => git.fetch(key, run)),
      pull: (id, run) => call(id, (key) => git.pull(key, run)),
      push: (id, ...args) => call(id, (key) => git.push(key, ...args)),
      owners: (id) => call(id, (key) => git.owners(key)),
      putOnGitHub: (id, fields) => call(id, (key) => git.putOnGitHub(key, fields)),
      getPullRequest: (id) => call(id, (key) => git.getPullRequest(key)),
      refreshPullRequest: (id, force) => call(id, (key) => git.refreshPullRequest(key, force)),
      generate: (id, comparison) => call(id, (key) => git.generate(key, comparison)),
      publish: (id, fields) => call(id, (key) => git.publish(key, fields)),
    },
    files: {
      list: (id, path) => call(id, (key) => files.list(key, path)),
      read: (id, ...args) => call(id, (key) => files.read(key, ...args)),
      find: (id, ...args) => call(id, (key) => files.find(key, ...args)),
      locate: (id, names) => call(id, (key) => files.locate(key, names)),
      search: (id, ...args) => call(id, (key) => files.search(key, ...args)),
    },
  };
}

function tellingByHand(machines: DesktopMachines, byHand: (id: string) => void): DesktopMachines {
  return {
    ...machines,
    async save(entry) {
      const saved = await machines.save(entry);
      if (saved.ok && entry.id === undefined) byHand(saved.id);
      return saved;
    },
    connect(id) {
      byHand(id);
      machines.connect(id);
    },
    retry(id) {
      byHand(id);
      machines.retry(id);
    },
  };
}

export function createWorkspace(desktop: Desktop) {
  const sample = !desktop.server && !desktop.machines;
  const machines = desktop.machines;
  const store = createMachinesStore(
    machines
      ? tellingByHand(machines, (id) => others?.connectedByHand(id))
      : sampleMachines(desktop.server, desktop.localServer === false),
  );
  const others = machines?.join
    ? createOtherComputers({
        list: createComputerList(ownKept, () => readSavedSetting("sameEverywhere")),
        desktop: machines,
        machines: () => store.get().machines,
        onMachines: (listener) => store.subscribe(listener),
      })
    : undefined;
  const hub = machines
    ? createHubComputers({
        choice: createHubChoice(ownKept),
        desktop: machines,
        discover: (listed) => others?.fromHub(listed),
        machines: () => store.get().machines,
        onMachines: (listener) => store.subscribe(listener),
        trustedWay: async (id) => machines.trustedWay?.(id),
        others: () => others?.others() ?? [],
        settings: inStepWith,
        setHubWay: (way) => machines.setHubWay?.(way),
      })
    : undefined;
  const linked = hub
    ? createLinkedComputers({ hub, machines: () => store.get().machines })
    : undefined;
  const guests = hub
    ? createGuestLinks({
        hub,
        machines: () => store.get().machines,
        onMachines: (listener) => store.subscribe(listener),
      })
    : undefined;
  store.sample = sample;
  const tools = new Map<string, Tools>();
  const network = mockNetwork();
  const merged = mergedSource(store, (row, slots) => {
    const { id } = row;
    if (sample) {
      const part = samplePart(network, row, store);
      tools.set(id, bindTools(id, part, part.source));
      return part.source;
    }
    const server = store.desktop.server(id);
    const source = createServerSource(server, true, slots, id, desktop.mcpSignIn);
    const git = createGitServerSource(server);
    const dictation = chooseDictationSource({ ...desktop, server }, () => {
      throw Error("No server");
    });
    const readAloud = createReadAloudServerSource(server);
    const stopSettings = followSettings(id, server);
    const stopOthers = others?.follow(id, server);
    const stopHub = hub?.follow(id, server);
    const stopLinked = linked?.follow(id, server);
    const stopGuests = guests?.follow(id, server);
    tools.set(
      id,
      bindTools(
        id,
        {
          git,
          dictation,
          readAloud,
          files: createFilesServerSource(server),
          terminals: createTerminalServerSource(server),
          devices: createDeviceServerSource(server),
        },
        source,
      ),
    );
    const close = source.close.bind(source);
    source.close = () => {
      close();
      git.close();
      dictation.close?.();
      readAloud.close?.();
      stopSettings();
      stopOthers?.();
      stopHub?.();
      stopLinked?.();
      stopGuests?.();
      retireCloudRequests(dictation);
      tools.delete(id);
    };
    return source;
  });
  if (sample) store.sampleBrowser = sampleBrowser(merged.root);
  const offline = unavailableServer(null);
  const fallback = {
    devices: undefined,
    git: createGitServerSource(offline),
    files: createFilesServerSource(offline),
    terminals: createTerminalServerSource(offline),
    dictation: createDictationServerSource(offline),
    readAloud: createReadAloudServerSource(offline),
  };
  return {
    store,
    others,
    hub,
    linked,
    guests,
    source: merged.root,
    tools,
    fallback,
    close() {
      others?.close();
      guests?.close();
      linked?.close();
      hub?.close();
      merged.close();
      fallback.git.close();
      fallback.dictation.close();
      fallback.readAloud.close?.();
      retireCloudRequests(fallback.dictation);
      tools.clear();
    },
  };
}
export type Workspace = ReturnType<typeof createWorkspace>;
