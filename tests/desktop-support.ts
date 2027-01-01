import { dirname } from "node:path";
import {
  ServerConnection,
  type Backoff,
  type Carrier,
  type ServerEvent,
} from "../apps/desktop/src/server-connection";
import type { ConnectionState } from "../apps/desktop/src/server-state";
import type { MachineServers, Machines } from "../apps/desktop/src/ssh/machines";
import { socketCarrier } from "../apps/desktop/src/socket-carrier";
import { readDesktop } from "../apps/web/src/desktop/desktop";
import type { RequestOutcome } from "../apps/web/src/desktop/server";
import type { MachineSettings } from "../apps/web/src/sessions/data";
import { createServerSource } from "../apps/web/src/sessions/server-source";

export { fastBackoff } from "../apps/desktop/src/ssh/test-support";

export const initialSettings: MachineSettings = {
  defaultPermissionMode: "full-access",
  defaultProjectTrust: "ask",
  newSessionAgent: null,
  titleWriter: null,
  gitTextWriter: null,
  dictationWriter: null,
  titleInstructions: "",
  worktreeFolder: null,
  projectsFolder: null,
  branchPrefix: "whaleshark/",
  branchNaming: "prefix",
  branchInstructions: "",
  gitTextStyle: "repository",
  gitTextRules: "",
  pullRequestTemplate: true,
  dropAgentCredit: false,
  gitAutoPull: false,
  worktreeIdleDays: 14,
  worktreeSweep: false,
  prepareWorktrees: false,
  updateAgents: false,
  checkAgentUpdates: true,
  updateByItself: true,
  continueAfterLimit: false,
  snoozeUntilLimit: false,
  agentBrowserAccess: true,
  modelAliases: [],
  allowPortForwardStreams: true,
  discoverSessionPorts: true,
  archiveAfterMerge: "off",
  archiveIdleDays: 7,
  archiveInactive: false,
  archiveKeepPullRequests: false,
  archiveOnClose: false,
  subagentDepth: 4,
  subagentsRunning: 4,
  subagentFailures: 3,
  agentSettingsAccess: "default",
  agentAnswerScope: "started",
  agentPreferences: {},
  onlyModels: {},
  agentDetails: {},
  onlyHere: [],
  promptSuggestions: true,
  keepAwake: true,
  keepRecord: true,
  quickReplies: {},
  usageSources: {},
};

const plain = <T>(value: T): T => structuredClone(value);

export function pageBridge(connection: MachineServers | ServerConnection, machines?: Machines) {
  const stateListeners = new Set<(value: unknown) => void>();
  const eventListeners = new Set<(value: unknown) => void>();
  connection.attachPage({
    state: (state: ConnectionState) => {
      for (const listener of stateListeners) listener(plain(state));
    },
    event: (event: ServerEvent) => {
      for (const listener of eventListeners) listener(plain(event));
      connection.acknowledge(1, event.machine, event.connection);
    },
  });
  const outcomes = new Map<string, RequestOutcome[]>();
  const listen = (set: Set<(value: unknown) => void>, listener: (value: unknown) => void) => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const desktop = readDesktop({
    machines,
    server: {
      getState: async (machine: unknown) =>
        plain("getState" in connection ? connection.getState(machine) : connection.pageState),
      request: async (...args: Parameters<MachineServers["request"]>) => {
        const outcome = plain(await connection.request(...plain(args)));
        const name = String(args[0]);
        outcomes.set(name, [...(outcomes.get(name) ?? []), outcome as RequestOutcome]);
        return outcome;
      },
      upload: async (...args: Parameters<MachineServers["upload"]>) =>
        plain(await connection.upload(...plain(args))),
      dropUpload: (...args: Parameters<MachineServers["dropUpload"]>) =>
        connection.dropUpload(...args),
      retry: (...args: Parameters<MachineServers["retry"]>) =>
        "getState" in connection ? connection.retry(...args) : connection.retry(),
      onStateChange: (listener: (value: unknown) => void) => listen(stateListeners, listener),
      onEvent: (listener: (value: unknown) => void) => listen(eventListeners, listener),
    },
  });
  const { server } = desktop;
  if (!server) throw new Error("The stand-in for the bridge is not a valid server part");
  return {
    desktop,
    server,
    outcomesOf: (method: string): readonly RequestOutcome[] => outcomes.get(method) ?? [],
  };
}

export function connectPage(connection: ServerConnection) {
  const bridge = pageBridge(connection);
  return { ...bridge, source: createServerSource(bridge.server) };
}

export function connectDesktop(socketPath: string, backoff?: Backoff) {
  let carrier: Carrier | undefined;
  const open = socketCarrier(dirname(socketPath));
  const connection = new ServerConnection({
    socket: socketPath,
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    backoff,
    openCarrier: (events) => (carrier = open(events)),
  });
  const page = connectPage(connection);
  connection.start();
  return {
    connection,
    ...page,
    dropSocket: () => carrier?.close(),
    close: () => {
      page.source.close();
      connection.close();
    },
  };
}

export type Desktop = ReturnType<typeof connectDesktop>;

export async function until(condition: () => boolean, what: string, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

type Page = { source: Pick<Desktop["source"], "getConnection"> };

export function status(desktop: Page) {
  const connection = desktop.source.getConnection();
  if (connection.source !== "server") throw new Error("Not a server source");
  return connection;
}

/** Waits until the source is live on a connection, and returns its number. */
export async function live(desktop: Page, after = 0): Promise<number> {
  await until(() => {
    const { state, live } = status(desktop);
    return state.state === "connected" && state.connection > after && live;
  }, `a live connection after connection ${after}`);
  const { state } = status(desktop);
  return state.state === "connected" ? state.connection : -1;
}
