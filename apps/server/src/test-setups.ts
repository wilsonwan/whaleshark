import { recordHandlers } from "./record/handlers.ts";
import { record } from "./record/index.ts";
import { RecordReceiver } from "./record/receiver.ts";
import { systemFiles } from "./files-system.ts";
import { payloadBytes, recordReply } from "./test-load.ts";
import { setupAdapter } from "./agent-setup/test-adapter.ts";
import { scaledClock, TestClock } from "./test-sessions.ts";
import type { SessionClock } from "./timeline.ts";
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { systemHostName, type HostNameSetup } from "./machine.ts";
import { acpAdapter, type AcpProgram } from "./acp.ts";
import type { AcpHooks } from "./acp-hooks.ts";
import { isObject } from "./acp-updates.ts";
import { antigravity } from "./antigravity.ts";
import { grok } from "./grok.ts";
import { copilot } from "./copilot.ts";
import { acpTest, acpTestMinimumVersion, usageHooks, conversationHooks } from "./test-acp-hooks.ts";
import { formatVersion, minimumVersions } from "./agent-versions.ts";
import type { AgentAdapter } from "./adapter.ts";
import { checkCacheMs } from "./agent-checks.ts";
import { serverEnvironmentReader } from "./agent-environment.ts";
import { claudeCodeAdapter, type ClaudeCodeProgram } from "./claude-code.ts";
import { codexAdapter, type CodexProgram } from "./codex.ts";
import { openCodeAdapter } from "./opencode.ts";
import { piAdapter } from "./pi.ts";
import { openCloudKeys } from "./cloud-keys.ts";
import { SavedSettings } from "./saved-settings/index.ts";
import { createDictationHandlers } from "./dictation/handlers.ts";
import { fakeDictation, placeTestModels, testDictation } from "./dictation/test-dictation.ts";
import { testReadAloud } from "./read-aloud/test-voice.ts";
import { titleAnswers, type TitleAnswer } from "./test-title.ts";
import { fakeAdapter, fakeAdapterWith } from "./fake-agent.ts";
import { fakeModels, refusedModelPrefix } from "./fake-scripts.ts";
import { clockOfTest, loopbackPhones } from "./phones/test-sshd.ts";
import { plainLauncher } from "./guests/test-launcher.ts";
import { noWay } from "./guests/way/test-way.ts";
import { firstTools } from "./tools/first-tools.ts";
import { badTools, testTools } from "./tools/test-catalogue.ts";
import {
  createHandlers,
  directoryHandlers,
  type Call,
  type HandlerOptions,
  type Handlers,
  type ServerParts,
} from "./methods.ts";
import { migrations, type Migration } from "./migrations.ts";
import { maxProjects } from "./projects.ts";
import type { OfferedMode } from "@whaleshark/protocol";
import type { ServerSetup } from "./server.ts";
import { idleCloseMs, maxSessions } from "./sessions.ts";
import {
  editorAdapter,
  approverAdapter,
  commanderAdapter,
  loudAdapter,
  missingAdapter,
  modesAdapter,
  pagerAdapter,
  strayAdapter,
} from "./test-adapters.ts";

const realHandlers = (parts: ServerParts): Handlers =>
  createHandlers(parts, {
    maxProjects,
    maxSessions,
    idleCloseMs,
    checkCacheMs,
    adapters: [],
    environment: serverEnvironmentReader,
    dictation: fakeDictation,
    tools: firstTools(),
  });

const phonesHandlers = (parts: ServerParts, options?: Partial<HandlerOptions>): Handlers =>
  createHandlers(parts, {
    maxProjects,
    maxSessions,
    idleCloseMs,
    checkCacheMs,
    adapters: [],
    environment: serverEnvironmentReader,
    dictation: fakeDictation,
    tools: firstTools(),
    phones: loopbackPhones(parts),
    guestLauncher: plainLauncher(),
    guestsOutside: noWay,
    sessionClock: clockOfTest(),
    ...options,
  });

export const standInPath = fileURLToPath(new URL("./claude-code-stand-in.ts", import.meta.url));

/** The version the stand-in reports in the `sessions` setup. */
export const standInVersion = "2.1.345";

/** A version older than the minimum, which the `claude-code-old` setup's stand-in reports. */
export const oldStandInVersion = "2.1.300";

export type StandInFlag =
  | `title-${TitleAnswer}`
  | "signed-out"
  | "unreadable"
  | "hang"
  | "no-cancel"
  | "keeps-queued"
  | "no-limits"
  | "hold-usage"
  | "ignore-usage-term"
  | "no-context"
  | "silent-context"
  | "no-commands"
  | "compacts-after-init"
  | "mcp-not-applied"
  | "mcp-omitted"
  | "mcp-missing"
  | "mcp-needs-auth"
  | "states-settings"
  | "states-general-settings"
  | "mute";

export function standIn(version: string, ...flags: StandInFlag[]): ClaudeCodeProgram {
  return { command: process.execPath, args: ["--disable-sigusr1", standInPath, version, ...flags] };
}

export const acpStandInPath = fileURLToPath(new URL("./acp-stand-in.ts", import.meta.url));

export const acpStandInVersion = formatVersion(minimumVersions.antigravity);
export const grokStandInVersion = `grok ${formatVersion(minimumVersions.grok)} (abc123, public 1.0.104)`;
export const copilotStandInVersion = formatVersion(minimumVersions.copilot);

export const acpOldStandInVersion = "0.9.0";

export type AcpStandInCapability =
  | "check"
  | "resume"
  | "load"
  | "audio"
  | "close"
  | "deaf-close"
  | "modes-only"
  | "conversation"
  | "delete"
  | "image"
  | "judge"
  | "http";

const acpTitleAnswers = [
  "normal",
  "long",
  "empty",
  "failure",
  "hang",
  "held",
  "permission",
  "question",
  "tool",
  "exit",
  "wrong-model",
  "no-delete",
  "refuse-delete",
  "malformed",
  "drift",
  "broken",
  "early-drift",
  "terminal",
  "level-change",
  "wrong-content",
  "wrong-update",
  "early-question",
  "early-permission",
  "hang-delete",
  "opening-tool",
  "tool-update",
  "cancelled",
] as const;

export function acpStandIn({
  version = acpStandInVersion,
  signInExit = 0,
  listing,
  title,
  capabilities = ["resume", "close"],
}: {
  version?: string;
  signInExit?: number | "hang";
  listing?: string;
  title?: (typeof acpTitleAnswers)[number];
  capabilities?: readonly AcpStandInCapability[];
} = {}): AcpProgram {
  return {
    command: process.execPath,
    args: [
      "--disable-sigusr1",
      acpStandInPath,
      version,
      String(signInExit),
      [
        ...capabilities,
        ...(listing ? ["listing-" + listing] : []),
        ...(title ? ["title-" + title] : []),
      ].join(",") || "none",
    ],
  };
}

export const acpVersions = { ...minimumVersions, acptest: acpTestMinimumVersion };

export function acpAgents(
  locate: (version: string) => AcpProgram | undefined,
): readonly AgentAdapter[] {
  return [
    acpAdapter(antigravity, { locate: () => locate(acpStandInVersion) }),
    acpAdapter(acpTest, { locate: () => locate(acpStandInVersion), versions: acpVersions }),
    acpAdapter(copilot, { locate: () => locate(copilotStandInVersion) }),
  ];
}

export const testAgents: readonly AgentAdapter[] = [
  fakeAdapter,
  claudeCodeAdapter({ locate: () => standIn(standInVersion) }),
  pagerAdapter,
  loudAdapter,
  missingAdapter,
  editorAdapter,
  approverAdapter,
  strayAdapter,
  commanderAdapter,
];

export const shortIdleMs = 300;

export const shortCheckCacheMs = 300;

/** How many pages the database of the `full-disk` setup can grow by. */
export const fullDiskPages = 64;

export const fewSessions = 3;

export const fewQueued = 25;

const noAgents = () => {
  throw new Error("This test setup offers no agents");
};

const noSessions = () => {
  throw new Error("This test setup has no sessions table");
};

const noAttachments = () => {
  throw new Error("This test setup has no attachments table");
};

const noSettings = () => {
  throw new Error("This test setup has no settings table");
};

export const fewProjects = 3;

const noDevices = () => {
  throw new Error("This test setup shows no devices");
};

const noProjects = () => {
  throw new Error("This test setup has no projects table");
};

const storageOnlyHandlers = (parts: ServerParts): Handlers => {
  parts.machine.start();
  return {
    ...directoryHandlers(parts.directory),
    "notifications.subscribe": noSessions,
    ...createDictationHandlers(
      {
        ...parts,
        saved: new SavedSettings(parts.db, () => Date.now()),
        keys: openCloudKeys(parts.dataDir, parts.log).dictation,
      },
      fakeDictation,
    ).handlers,
    "folders.list": noProjects,
    "folders.repositories": noProjects,
    "server.activity": noProjects,
    "projects.add": noProjects,
    "projects.create": noProjects,
    "projects.bring": noProjects,
    "projects.places": noProjects,
    "projects.toTrust": noProjects,
    "forge.repository": noProjects,
    "projects.setApart": noProjects,
    "projects.clone": noProjects,
    "projects.repositories": noProjects,
    "clones.subscribe": noProjects,
    "clones.cancel": noProjects,
    "projects.rename": noProjects,
    "projects.icon": noProjects,
    "projects.icons": noProjects,
    "projects.setChoices": noProjects,
    "projects.setTrust": noProjects,
    "projects.setVariables": noProjects,
    "projects.setSecret": noProjects,
    "projects.removal": noProjects,
    "projects.remove": noProjects,
    "settings.update": noSettings,
    "settings.follow": noSettings,
    "titleApi.state": noSettings,
    "titleApi.check": noSettings,
    "titleApi.setKey": noSettings,
    "titleApi.removeKey": noSettings,
    "agents.setSecret": noSettings,
    "readAloud.subscribe": noSettings,
    "readAloud.download": noSettings,
    "readAloud.cancelDownload": noSettings,
    "readAloud.deleteModel": noSettings,
    "readAloud.configure": noSettings,
    "readAloud.setKey": noSettings,
    "readAloud.useDictationKey": noSettings,
    "readAloud.removeKey": noSettings,
    "readAloud.consent": noSettings,
    "readAloud.cloudModels": noSettings,
    "readAloud.cloudVoices": noSettings,
    "readAloud.start": noSettings,
    "readAloud.next": noSettings,
    "readAloud.stop": noSettings,
    "savedSettings.subscribe": noSettings,
    "savedSettings.put": noSettings,
    "favorites.add": noSettings,
    "favorites.remove": noSettings,
    "mcp.add": noSettings,
    "mcp.update": noSettings,
    "mcp.remove": noSettings,
    "mcp.setSecret": noSettings,
    "mcp.setSwitch": noSettings,
    "mcp.scanImports": noSettings,
    "mcp.importServers": noSettings,
    "mcp.repoFiles": noSettings,
    "mcp.signInStart": noSettings,
    "mcp.signInFinish": noSettings,
    "mcp.signInCancel": noSettings,
    "mcp.signOut": noSettings,
    "agents.list": noAgents,
    "agents.setupProviders": noAgents,
    "agents.setupStart": noAgents,
    "agents.setupInput": noAgents,
    "agents.setupStop": noAgents,
    "agents.setupRuns": noAgents,
    "agents.models": noAgents,
    "sessions.start": noSessions,
    "sessions.switchAgent": noSessions,
    "sessions.setMode": noSessions,
    "sessions.setModel": noSessions,
    "sessions.compact": noSessions,
    "sessions.commands": noSessions,
    "sessions.send": noSessions,
    "sessions.stop": noSessions,
    "sessions.stopSubagent": noSessions,
    "sessions.stopBackground": noSessions,
    "sessions.answer": noSessions,
    "sessions.queue": noSessions,
    "sessions.unqueue": noSessions,
    "sessions.editQueued": noSessions,
    "sessions.moveQueued": noSessions,
    "sessions.sendQueued": noSessions,
    "sessions.restoreQueued": noSessions,
    "sessions.rename": noSessions,
    "sessions.pin": noSessions,
    "sessions.keep": noSessions,
    "sessions.snooze": noSessions,
    "sessions.goOn": noSessions,
    "sessions.archive": noSessions,
    "sessions.markRead": noSessions,
    "sessions.markUnread": noSessions,
    "sessions.archived": noSessions,
    "sessions.search": noSessions,
    "sessions.points": noSessions,
    "sessions.goBack": noSessions,
    "sessions.undoGoBack": noSessions,
    "sessions.copy": noSessions,
    "sideChats.open": noSessions,
    "sideChats.send": noSessions,
    "sideChats.stop": noSessions,
    "sideChats.delete": noSessions,
    "sideChats.restore": noSessions,
    "sessions.moveToWorktree": noSessions,
    "sessions.worktree": noSessions,
    "worktrees.check": noSessions,
    "worktrees.remove": noSessions,
    "worktrees.cleanupPlan": noSessions,
    "worktrees.cleanUp": noSessions,
    "sessions.get": noSessions,
    "timeline.fetch": noSessions,
    "timeline.edits": noSessions,
    "timeline.subscribe": noSessions,
    "timeline.unsubscribe": noSessions,
    "git.status": noProjects,
    "git.diff": noProjects,
    "git.baseFiles": noProjects,
    "git.stage": noProjects,
    "git.unstage": noProjects,
    "git.commit": noProjects,
    "git.fetch": noProjects,
    "git.pull": noProjects,
    "git.push": noProjects,
    "git.writeMessage": noProjects,
    "git.startBranch": noProjects,
    "pullRequests.get": noProjects,
    "links.list": noProjects,
    "links.refresh": noProjects,
    "links.get": noProjects,
    "links.add": noProjects,
    "links.remove": noSessions,
    "pullRequests.watch": noProjects,
    "pullRequests.refresh": noProjects,
    "pullRequests.generate": noProjects,
    "pullRequests.publish": noProjects,
    "forge.account": noProjects,
    "forge.repositories": noProjects,
    "forge.signIn": noProjects,
    "forge.signInStop": noProjects,
    "forge.issues": noProjects,
    "forge.issue": noProjects,
    "forge.pullRequests": noProjects,
    "forge.pullRequest": noProjects,
    "forge.changedFiles": noProjects,
    "forge.fileDiff": noProjects,
    "forge.startText": noProjects,
    "forge.comments": noProjects,
    "forge.comment": noProjects,
    "forge.runs": noProjects,
    "forge.run": noProjects,
    "forge.createIssue": noProjects,
    "forge.editIssue": noProjects,
    "forge.setIssueState": noProjects,
    "forge.addComment": noProjects,
    "forge.setLabels": noProjects,
    "forge.setAssignees": noProjects,
    "forge.setMilestone": noProjects,
    "forge.addSubIssue": noProjects,
    "forge.removeSubIssue": noProjects,
    "forge.rerunRun": noProjects,
    "forge.cancelRun": noProjects,
    "forge.choices": noProjects,
    "files.list": noProjects,
    "files.read": noProjects,
    "worktrees.bases": noProjects,
    "projects.setWorktreeSettings": noProjects,
    "terminals.list": noProjects,
    "terminals.create": noProjects,
    "terminals.attach": noProjects,
    "terminals.detach": noProjects,
    "terminals.input": noProjects,
    "terminals.read": noProjects,
    "terminals.resize": noProjects,
    "terminals.close": noProjects,
    "devices.list": noDevices,
    "devices.unwatch": noDevices,
    "devices.attach": noDevices,
    "devices.giveBack": noDevices,
    "devices.start": noDevices,
    "devices.stop": noDevices,
    "devices.setAtOnce": noDevices,
    "devices.create": noDevices,
    "devices.change": noDevices,
    "devices.delete": noDevices,
    "devices.moreVersions": noDevices,
    "devices.toolsOffer": noDevices,
    "devices.installTools": noDevices,
    "devices.cancelTools": noDevices,
    "devices.pair": noDevices,
    "devices.connect": noDevices,
    "devices.openBuild": noDevices,
    "devices.detach": noDevices,
    "builds.read": noSessions,
    "files.search": noProjects,
    "browser.announce": noProjects,
    "pages.read": noSessions,
    "pages.restore": noSessions,
    "pages.list": noSessions,
    "usage.limits": noSessions,
    "usage.spendReset": noSessions,
    "usage.report": noSessions,
    "attachments.upload": noAttachments,
    "attachments.read": noAttachments,
    "images.read": noAttachments,
    "ports.list": noProjects,
    ...recordHandlers(
      parts.dataDir,
      new RecordReceiver({ record, dataDir: parts.dataDir, log: parts.log }),
    ),
    "files.find": noProjects,
    "files.locate": noProjects,
    "skills.list": noProjects,
    "forge.lineComment": noProjects,
    "forge.reply": noProjects,
    "forge.review": noProjects,
    "forge.resolveThread": noProjects,
    "forge.editPullRequest": noProjects,
    "forge.setDraft": noProjects,
    "forge.updateBranch": noProjects,
    "forge.merge": noProjects,
    "forge.setAutoMerge": noProjects,
    "forge.setPullRequestState": noProjects,
    "schedules.create": noSessions,
    "schedules.update": noSessions,
    "schedules.get": noSessions,
    "schedules.delete": noSessions,
    "schedules.runs": noSessions,
    "schedules.runNow": noSessions,
    "forge.log": noProjects,
    "forge.logSearch": noProjects,
    "forge.logEnd": noProjects,
    "hub.subscribe": noSettings,
    "hub.key": noSettings,
    "hub.admit": noSettings,
    "hub.join": noSettings,
    "hub.remove": noSettings,
    "hub.reach": noSettings,
    "hub.take": noSettings,
    "hub.follow": noSettings,
    "hub.mcpAdd": noSettings,
    "hub.mcpShare": noSettings,
    "hub.mcpLeaveOut": noSettings,
    "hub.mcpMove": noSettings,
    "hub.mcpKeep": noSettings,
    "computerLinks.subscribe": noSettings,
    "computerLinks.switch": noSettings,
    "computerLinks.key": noSettings,
    "computerLinks.admit": noSettings,
    "computerLinks.join": noSettings,
    "computerLinks.end": noSettings,
    "computerLinks.allow": noSettings,
    "guests.subscribe": noSessions,
    "guests.switch": noSessions,
    "guests.outside": noSessions,
    "guests.lookAgain": noSessions,
    "guests.make": noSessions,
    "guests.renew": noSessions,
    "guests.stop": noSessions,
    "guests.closeSuggestion": noSessions,
    "guests.lend": noSessions,
    "guests.takeBack": noSessions,
    "phones.subscribe": noSessions,
    "phones.pair": noSessions,
    "phones.answer": noSessions,
    "phones.cancel": noSessions,
    "phones.remove": noSessions,
    "phones.ask": noSessions,
    "phones.arrived": noSessions,
    "phones.introduce": noSessions,
    "phones.letIn": noSessions,
    "computers.subscribe": noSessions,
    "computers.reached": noSessions,
    "computers.door": noSessions,
    "access.ask": noSessions,
    "access.open": noSessions,
    "access.cancel": noSessions,
    "access.subscribe": noSessions,
    "access.offer": noSessions,
    "access.answer": noSessions,
    "access.agree": noSessions,
    "forge.markSeen": noProjects,
  };
};

const [first] = migrations;
if (first === undefined) throw new Error("The real list of migrations is empty");

function table(number: number, name: string): Migration {
  return {
    number,
    name: `create the test table ${name}`,
    run(db) {
      db.exec(`CREATE TABLE ${name} (id INTEGER PRIMARY KEY, note TEXT NOT NULL)`);
    },
  };
}

function failing(number: number): Migration {
  return {
    number,
    name: `create the test table t${number}, then fail`,
    run(db) {
      db.exec(`CREATE TABLE t${number} (id INTEGER PRIMARY KEY)`);
      throw new Error(`Test migration ${number} fails on purpose`);
    },
  };
}

/** The file a waiting test migration waits for, next to the data folder. */
export function releaseFile(dataDir: string): string {
  return join(dirname(dataDir), "release-migration");
}

function pause(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const waiting: Migration = {
  number: 2,
  name: "wait until the test lets it go",
  run(db) {
    const location = db.location();
    if (location === null) throw new Error("The database has no file");
    const release = releaseFile(dirname(location));
    process.stderr.write("Test migration 2 started\n");
    while (!existsSync(release)) pause(20);
    db.exec("CREATE TABLE waited (id INTEGER PRIMARY KEY)");
  },
};

const asynchronous = {
  number: 2,
  name: "create a table after the transaction, which is refused",
  run: (async (db: DatabaseSync) => {
    await Promise.resolve();
    db.exec("CREATE TABLE late (id INTEGER PRIMARY KEY)");
  }) as unknown as Migration["run"],
} satisfies Migration;

const six = [first, table(2, "two"), table(3, "three"), table(4, "four"), table(5, "five")];

function damageError(): unknown {
  const db = new DatabaseSync(":memory:");
  try {
    db.deserialize(new Uint8Array(4096).fill(7));
    db.prepare("SELECT count(*) FROM sqlite_schema").get();
  } catch (error) {
    return error;
  } finally {
    db.close();
  }
  throw new Error("Reading the bytes did not fail");
}

function withMigrations(list: readonly Migration[]): ServerSetup {
  return { migrations: list, handlers: storageOnlyHandlers, hostName: systemHostName };
}

/** The file the `host-name-file` setup reads the host name from, next to the data folder. */
function hostNameFile(dataDir: string): string {
  return join(dirname(dataDir), "host-name");
}

/** Changes the name in one step, because a running server may read it at any moment. */
export function writeHostName(dataDir: string, name: string): void {
  const file = hostNameFile(dataDir);
  writeFileSync(file + ".new", name);
  renameSync(file + ".new", file);
}

const hostNameFromFile: HostNameSetup = {
  read: (dataDir) => readFileSync(hostNameFile(dataDir), "utf8"),
  checkIntervalMs: 100,
};

/** The interval of the `rapid-host-name` setup: as short as a timer allows. */
export const rapidCheckMs = 1;

function rapidHostName(): HostNameSetup {
  let reads = 0;
  return {
    read: () => `${"🐋".repeat(245)}${String(reads++).padStart(10, "0")}`,
    checkIntervalMs: rapidCheckMs,
  };
}

export function freeSpaceFile(dataDir: string): string {
  return join(dirname(dataDir), "free-space");
}

export function programChangedFile(dataDir: string): string {
  return join(dirname(dataDir), "program-changed");
}

function onlyClaudeCode(
  locateIn: (dataDir: string) => () => ClaudeCodeProgram | undefined,
  cacheMs = checkCacheMs,
  clock?: SessionClock,
): ServerSetup {
  return {
    migrations,
    clock,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs: cacheMs,
        adapters: [claudeCodeAdapter({ locate: locateIn(parts.dataDir), clock })],
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
        sessionClock: clock,
      }),
    hostName: systemHostName,
  };
}

function onlyClaudeCodeChanging(
  changed: () => ClaudeCodeProgram | undefined,
  cacheMs?: number,
): ServerSetup {
  return onlyClaudeCode(
    (dataDir) => () =>
      existsSync(programChangedFile(dataDir)) ? changed() : standIn(standInVersion),
    cacheMs,
  );
}

function withAdapters(
  adapters: readonly AgentAdapter[],
  dictation = fakeDictation,
  tools = firstTools,
  clock?: SessionClock,
): ServerSetup {
  return {
    migrations,
    clock,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters,
        environment: serverEnvironmentReader,
        dictation,
        tools: tools(),
        sessionClock: clock,
      }),
    hostName: systemHostName,
  };
}

export function openCodeStandIn(scenario = "normal", version = "2.5.1") {
  return {
    command: process.execPath,
    args: [
      "--disable-sigusr1",
      fileURLToPath(new URL("./opencode-stand-in.ts", import.meta.url)),
      version,
      scenario,
    ],
  };
}

function withScaledClock(
  build: (clock: SessionClock) => readonly AgentAdapter[],
  factor = 10,
): ServerSetup {
  const clock = scaledClock(factor);
  return withAdapters(build(clock), fakeDictation, firstTools, clock);
}

function onlyOpenCode(
  scenario = "normal",
  version = "2.5.1",
  omit?: (keyof AgentAdapter["capabilities"])[],
  clock?: SessionClock,
): ServerSetup {
  return withAdapters(
    [
      openCodeAdapter({
        omit,
        clock,
        locate: () => (scenario === "missing" ? undefined : openCodeStandIn(scenario, version)),
      }),
    ],
    fakeDictation,
    firstTools,
    clock,
  );
}

export const filesOnlyAdapter: AgentAdapter = {
  ...fakeAdapter,
  id: "filesonly",
  name: "Files only",
  capabilities: { ...fakeAdapter.capabilities, images: false },
};

/** Signed in only while `KEYED_TOKEN` starts with `good-`. It repeats a token it refuses. */
export const keyedAdapter: AgentAdapter = {
  ...fakeAdapter,
  id: "keyed",
  name: "Keyed",
  async check({ env }) {
    const token = env.KEYED_TOKEN;
    if (token === undefined)
      return { state: "signed-out", version: "1.0.0", message: "Set KEYED_TOKEN to sign in." };
    if (!token.startsWith("good-"))
      return {
        state: "signed-out",
        version: "1.0.0",
        message: `Keyed refused the token ${token}.`,
      };
    return { state: "ready", version: "1.0.0" };
  },
  async listModels({ env }) {
    if (!env.KEYED_TOKEN?.startsWith("good-")) throw new Error("Keyed is signed out");
    return fakeModels;
  },
};

export const refusedModel = {
  id: `${refusedModelPrefix}fake`,
  name: "Refused",
  description: null,
  default: false,
  thinkingLevels: [],
  defaultThinkingLevel: null,
};

/** The file the `held-listing` setup's listing of models waits for, next to the data folder. */
export function modelsReleaseFile(dataDir: string): string {
  return join(dirname(dataDir), "release-models");
}

function withFake(fake: (dataDir: string) => AgentAdapter, clock?: SessionClock): ServerSetup {
  return {
    migrations,
    clock,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents.map((agent) => (agent.id === "fake" ? fake(parts.dataDir) : agent)),
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
        sessionClock: clock,
      }),
    hostName: systemHostName,
  };
}

function withGuests(
  options: Pick<HandlerOptions, "guestLauncher" | "guestsOutside" | "serviceManager">,
): ServerSetup {
  return {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
        ...options,
      }),
    hostName: systemHostName,
  };
}

/** The held output, per connection and in total, past which the `small-output` setups cut. */
export const smallOutputLimits = { connection: 2 * 1024 * 1024, total: 4 * 1024 * 1024 };

function withOutputLimits(outputLimits: NonNullable<ServerSetup["outputLimits"]>): ServerSetup {
  return {
    migrations,
    outputLimits,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: testTools(),
      }),
    hostName: systemHostName,
  };
}

async function untilReleased(file: string): Promise<void> {
  while (!existsSync(file)) await new Promise((resolve) => setTimeout(resolve, 20));
}

function onlyAcp(options: Parameters<typeof acpStandIn>[0] | null = {}): ServerSetup {
  return withAdapters(
    acpAgents((version) => (options ? acpStandIn({ version, ...options }) : undefined)),
  );
}

function onlyAcpChanging(
  changed: () => AcpProgram | undefined,
  cacheMs = checkCacheMs,
): ServerSetup {
  return {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs: cacheMs,
        adapters: acpAgents((version) =>
          existsSync(programChangedFile(parts.dataDir)) ? changed() : acpStandIn({ version }),
        ),
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
      }),
    hostName: systemHostName,
  };
}

export const codexStandInPath = fileURLToPath(new URL("./codex-stand-in.ts", import.meta.url));

/** The oldest Codex supported. */
export const codexStandInVersion = "0.177.1";

export const oldCodexVersion = "0.170.0";

export type CodexStandInLogin = "signed-out" | "hang";

export function codexStandIn(version: string, login?: CodexStandInLogin): CodexProgram {
  return {
    command: process.execPath,
    args: [
      "--disable-sigusr1",
      codexStandInPath,
      version,
      login === "signed-out" ? "1" : (login ?? "0"),
      "--",
    ],
  };
}

function onlyCodex(
  locateIn: (dataDir: string) => () => CodexProgram | undefined,
  { cacheMs = checkCacheMs, idleMs = idleCloseMs } = {},
): ServerSetup {
  return {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs: idleMs,
        checkCacheMs: cacheMs,
        adapters: [codexAdapter({ locate: locateIn(parts.dataDir) })],
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
      }),
    hostName: systemHostName,
  };
}

export function piStandIn(version = "1.10.0", auth = 0, script = "normal") {
  return {
    command: process.execPath,
    args: [
      "--disable-sigusr1",
      fileURLToPath(new URL("../../../scripts/pi-stand-in.ts", import.meta.url)),
      version,
      String(auth),
      script,
    ],
  };
}

export const titleHooks = {
  ...conversationHooks,
  authMethod: "silent",
  titleModel: { model: "two", level: "low" },
  titleSetup: { args: ["--isolated-title"], settings: { _meta: { isolate: true } } },
  titleDelete: true,
} satisfies AcpHooks;

function withAcpTitle(
  answer: (typeof acpTitleAnswers)[number],
  hooks: AcpHooks = titleHooks,
  clock?: SessionClock,
) {
  return withAdapters(
    [
      acpAdapter(hooks, {
        versions: acpVersions,
        clock,
        locate: () =>
          acpStandIn({
            title: answer,
            capabilities: ["resume", "close", "conversation", "delete"],
          }),
      }),
    ],
    fakeDictation,
    firstTools,
    clock,
  );
}

export const toolsHooks: AcpHooks = {
  ...acpTest,
  modes: { ask: "default", "accept-edits": "accept-edits", auto: "auto", "full-access": "app" },
  fullAccessBase: "accept-edits",
  tools: true,
  relayedServers: true,
  toolArgs: ["--with-tools"],
  mcpTool(call) {
    const origin = isObject(call._meta) && call._meta.injected;
    if (isObject(origin) && typeof origin.server === "string" && typeof origin.tool === "string")
      return { server: origin.server, tool: origin.tool };
  },
};

function withAcpTools(variant: "resume" | "load" | "no-http" | "no-origin" | "missing") {
  return withAdapters(
    [
      acpAdapter(variant === "no-origin" ? { ...toolsHooks, mcpTool: undefined } : toolsHooks, {
        versions: acpVersions,
        locate: () =>
          variant === "missing"
            ? undefined
            : acpStandIn({
                capabilities:
                  variant === "no-http"
                    ? ["resume", "close"]
                    : [variant === "load" ? "load" : "resume", "close", "http"],
              }),
      }),
    ],
    fakeDictation,
    testTools,
  );
}

function grokClockSetup(): ServerSetup {
  const clock = new TestClock();
  const setup = withAdapters(
    [acpAdapter(grok, { clock, locate: () => acpStandIn({ version: grokStandInVersion }) })],
    fakeDictation,
    firstTools,
    clock,
  );
  return {
    ...setup,
    handlers(parts) {
      return {
        ...setup.handlers(parts),
        ping() {
          clock.advance(Number(readFileSync(join(parts.home, "advance"), "utf8")));
          return {};
        },
      };
    },
  };
}

const agentsByCheckState: Record<string, readonly AgentAdapter[]> = {
  outdated: [
    codexAdapter({ locate: () => codexStandIn(oldCodexVersion) }),
    openCodeAdapter({ locate: () => openCodeStandIn("normal", "1.9.0") }),
    ...acpAgents(() => acpStandIn({ version: acpOldStandInVersion })),
    claudeCodeAdapter({ locate: () => standIn(oldStandInVersion) }),
    piAdapter(() => piStandIn("1.8.0")),
  ],
  missing: [
    codexAdapter({ locate: () => undefined }),
    openCodeAdapter({ locate: () => undefined }),
    ...acpAgents(() => undefined),
    claudeCodeAdapter({ locate: () => undefined }),
    piAdapter(() => undefined),
  ],
  unknown: [
    codexAdapter({ locate: () => codexStandIn("unreadable") }),
    openCodeAdapter({ locate: () => openCodeStandIn("normal", "unreadable") }),
    ...acpAgents(() => acpStandIn({ version: "unreadable" })),
    claudeCodeAdapter({ locate: () => standIn("unreadable") }),
  ],
  "signed-out": [
    codexAdapter({ locate: () => codexStandIn(codexStandInVersion, "signed-out") }),
    ...acpAgents((version) => acpStandIn({ version, signInExit: 1 })),
    claudeCodeAdapter({ locate: () => standIn(standInVersion, "signed-out") }),
  ],
};

export const testSetups: Record<string, ServerSetup> = {
  "count-reads": {
    migrations,
    hostName: systemHostName,
    handlers: (parts) => {
      const handlers = realHandlers(parts);
      const open = systemFiles.open.bind(systemFiles);
      systemFiles.open = async (path) => {
        let yielded = false;
        setImmediate(() => {
          yielded = true;
        });
        const file = await open(path);
        const read = file.read.bind(file);
        file.read = async (...args) => {
          const result = await read(...args);
          if (yielded) appendFileSync(join(parts.home, "yielded"), ".");
          file.read = read;
          return result;
        };
        return file;
      };
      let count = 0;
      const finished = <T>(value: T) => {
        appendFileSync(join(parts.home, "finished"), ".");
        count++;
        return value;
      };
      return {
        ...handlers,
        "folders.list": async (params, call) =>
          finished(await handlers["folders.list"](params, call)),
        ping: async (params, call) => {
          const reply = await handlers.ping(params, call);
          recordReply(parts.home, count);
          return reply;
        },
        "files.read": async (params, call) => finished(await handlers["files.read"](params, call)),
      };
    },
  },
  awake: {
    migrations,
    hostName: systemHostName,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: [fakeAdapter],
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
        sleepBlock: () => {
          parts.log("Sleep blocked");
          return {
            check: async () => "unavailable",
            release: () => parts.log("Sleep allowed"),
          };
        },
      }),
  },
  "worktree-cleanup": {
    migrations,
    hostName: systemHostName,
    handlers(parts) {
      const sessionClock = new TestClock();
      const handlers = createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: [fakeAdapter],
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
        sessionClock,
      });
      return {
        ...handlers,
        ping: () => {
          const elapsed = Number(readFileSync(join(parts.home, "advance"), "utf8"));
          sessionClock.advance(elapsed);
          return {};
        },
      };
    },
  },
  ...Object.fromEntries(
    titleAnswers.map((answer) => {
      const clock = answer === "hang" ? scaledClock(10) : undefined;
      return [
        "titles-" + answer,
        {
          ...withAdapters(
            [
              fakeAdapterWith({ titleAnswer: answer, clock }),
              piAdapter(() => piStandIn(undefined, 0, answer), clock),
              claudeCodeAdapter({
                locate: () => standIn(standInVersion, `title-${answer}`),
                clock,
              }),
            ],
            testDictation({ name: "dictated" }),
            firstTools,
            clock,
          ),
          clock: undefined,
        },
      ];
    }),
  ),
  pi: withAdapters([piAdapter(() => piStandIn())]),
  "titles-dialog": withAdapters([piAdapter(() => piStandIn(undefined, 0, "dialog"))]),
  "titles-unpriced": withAdapters([piAdapter(() => piStandIn(undefined, 0, "unpriced"))]),
  "pi-failed-start": withAdapters([piAdapter(() => piStandIn(undefined, 0, "failed-start"))]),
  "pi-tools-refused": withAdapters([piAdapter(() => piStandIn(undefined, 0, "tools-refused"))]),
  "pi-signed-out": withAdapters([piAdapter(() => piStandIn("1.10.0", 2))]),
  one: withMigrations([first]),
  three: withMigrations([first, table(2, "two"), table(3, "three")]),
  four: withMigrations([first, table(2, "two"), table(3, "three"), table(4, "four")]),
  "four-failing": withMigrations([first, table(2, "two"), failing(3), table(4, "four")]),
  six: withMigrations([...six, table(6, "six")]),
  "six-failing": withMigrations([...six, failing(6)]),
  "foreign-key": withMigrations([
    first,
    {
      number: 2,
      name: "leave a row that breaks a foreign key",
      run(db) {
        db.exec(`
          CREATE TABLE parent (id INTEGER PRIMARY KEY);
          CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent (id));
          INSERT INTO child (id, parent_id) VALUES (1, 42);
        `);
      },
    },
  ]),
  waiting: withMigrations([first, waiting]),
  async: withMigrations([first, asynchronous]),
  // The real migrations, with a `ping` that fails as a method that read a damaged database would.
  "damaged-ping": {
    migrations,
    handlers: (parts) => ({
      ...realHandlers(parts),
      ping: () => {
        throw damageError();
      },
    }),
    hostName: systemHostName,
  },
  // The real migrations and handlers, letting phones in through the SSH server of a test, with the
  // keys in the folder that HOME names.
  phones: {
    migrations,
    handlers: (parts) => phonesHandlers(parts),
    hostName: systemHostName,
  },
  "phones-agents": {
    migrations,
    handlers: (parts) => phonesHandlers(parts, { adapters: [fakeAdapter] }),
    hostName: systemHostName,
  },
  guests: withGuests({ guestLauncher: plainLauncher(), guestsOutside: noWay }),
  "guests-service": withGuests({ serviceManager: true }),
  "host-name-file": { migrations, handlers: realHandlers, hostName: hostNameFromFile },
  // The real migrations and handlers, with a host name that changes at every read.
  "rapid-host-name": { migrations, handlers: realHandlers, hostName: rapidHostName() },
  "few-projects": {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects: fewProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: [],
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: firstTools(),
      }),
    hostName: systemHostName,
  },
  "agent-setup": withAdapters([setupAdapter]),
  sessions: {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: testTools(),
      }),
    hostName: systemHostName,
  },
  "switch-agent": withAdapters([
    fakeAdapter,
    { ...fakeAdapterWith({}), id: "other", name: "Other agent" },
    piAdapter(() => piStandIn()),
    openCodeAdapter({ locate: () => openCodeStandIn() }),
  ]),
  "files-only": withAdapters([fakeAdapter, filesOnlyAdapter]),
  keyed: withAdapters([keyedAdapter]),
  idle: {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs: shortIdleMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: testTools(),
      }),
    hostName: systemHostName,
  },
  "real-eleven": withMigrations(migrations.slice(0, 11)),
  // A database that can grow by only 64 pages: a disk that fills while a turn runs.
  "full-disk": {
    migrations,
    handlers: (parts) => {
      const handlers = createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: testTools(),
      });
      const { page_count: pages } = parts.db.prepare("PRAGMA page_count").get() as {
        page_count: number;
      };
      parts.db.exec(`PRAGMA max_page_count = ${pages + fullDiskPages}`);
      return handlers;
    },
    hostName: systemHostName,
  },
  // Its disk has as many free bytes as `freeSpaceFile` says.
  "filling-disk": {
    ...withFake(() => fakeAdapter),
    freeSpace: (folder) => Number(readFileSync(freeSpaceFile(folder), "utf8")),
  },
  "bad-catalogue": {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: fakeDictation,
        tools: badTools(),
      }),
    hostName: systemHostName,
  },
  "small-output": withOutputLimits({ maxHeldOutputBytes: smallOutputLimits.connection }),
  "small-total-output": withOutputLimits({ maxHeldBytes: smallOutputLimits.total }),
  dictation: {
    migrations,
    handlers: (parts) =>
      createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: [],
        environment: serverEnvironmentReader,
        dictation: testDictation({ name: "stream" }),
        tools: firstTools(),
      }),
    hostName: systemHostName,
  },
  voice: {
    migrations,
    handlers: (parts) => {
      placeTestModels(parts.dataDir);
      return createHandlers(parts, {
        maxProjects,
        maxSessions,
        idleCloseMs,
        checkCacheMs,
        adapters: testAgents,
        environment: serverEnvironmentReader,
        dictation: testDictation({ name: "echo" }),
        readAloud: testReadAloud(),
        tools: testTools(),
      });
    },
    hostName: systemHostName,
  },
  ...Object.fromEntries(
    (["limits", "limits-fail", "limits-slow", "spend-reset"] as const).map((limits) => [
      limits,
      withFake(() => fakeAdapterWith({ limits })),
    ]),
  ),
  "refusing-model": withFake(() => fakeAdapterWith({ models: [...fakeModels, refusedModel] })),
  "held-listing": withFake((dataDir) =>
    fakeAdapterWith({ listing: () => untilReleased(modelsReleaseFile(dataDir)) }),
  ),
  "no-modes": withAdapters([modesAdapter("no-modes", [])]),
  "app-enforced-auto": withAdapters([
    modesAdapter("app-auto", [{ mode: "auto", enforcedBy: "app" } satisfies OfferedMode]),
  ]),
  acp: onlyAcp(),
  "grok-clock": grokClockSetup(),
  grok: withAdapters([
    acpAdapter(grok, { locate: () => acpStandIn({ version: grokStandInVersion }) }),
  ]),
  "copilot-usage": withAdapters([
    acpAdapter(copilot, {
      locate: () =>
        acpStandIn({
          version: copilotStandInVersion,
          capabilities: ["load", "close", "conversation"],
        }),
    }),
  ]),
  "copilot-conversation": onlyAcp({
    capabilities: ["resume", "close", "conversation", "image", "http", "delete"],
  }),
  "copilot-tools": withAdapters(
    [
      acpAdapter(
        {
          ...copilot,
          modeAllowed: undefined,
          tools: true,
          relayedServers: true,
          mcpTool: toolsHooks.mcpTool,
        },
        {
          locate: () =>
            acpStandIn({
              version: copilotStandInVersion,
              capabilities: ["resume", "close", "http"],
            }),
        },
      ),
    ],
    fakeDictation,
    testTools,
  ),
  "copilot-modes": withScaledClock((clock) => [
    acpAdapter(copilot, {
      clock,
      locate: () =>
        acpStandIn({ version: copilotStandInVersion, capabilities: ["resume", "close", "judge"] }),
    }),
  ]),
  "acp-no-close": onlyAcp({ capabilities: ["resume"] }),
  "acp-missing": onlyAcp(null),
  "acp-old": onlyAcp({ version: acpOldStandInVersion }),
  "acp-signed-out": onlyAcp({ signInExit: 1 }),
  "acp-missing-later-short-cache": onlyAcpChanging(() => undefined, shortCheckCacheMs),
  opencode: onlyOpenCode(),
  "opencode-writer": withAdapters([
    openCodeAdapter({ locate: () => openCodeStandIn() }),
    claudeCodeAdapter({ locate: () => standIn(standInVersion, "title-normal") }),
  ]),
  ...Object.fromEntries(
    [
      "clash",
      "unreadable",
      "unsupported",
      "late-clash",
      "missing",
      "refused",
      "lost",
      "hang",
      "shutdown",
    ].map((name) => [`opencode-mcp-${name}`, onlyOpenCode(`mcp-${name}`)]),
  ),
  "opencode-outdated": onlyOpenCode("normal", "2.5.0"),
  "opencode-no-steer": onlyOpenCode("normal", "2.5.1", ["steer"]),
  "opencode-nonloopback": onlyOpenCode("nonloopback"),
  "opencode-unprotected": onlyOpenCode("unprotected"),
  "opencode-never": onlyOpenCode("never"),
  "opencode-starting": onlyOpenCode("starting", "2.5.1", undefined, scaledClock(10)),
  "opencode-taken": onlyOpenCode("taken"),
  "claude-code-ignore-usage-term": onlyClaudeCode(
    () => () => standIn(standInVersion, "ignore-usage-term"),
    checkCacheMs,
    scaledClock(10),
  ),
  "claude-code-missing": onlyClaudeCode(() => () => undefined),
  "claude-code-old": onlyClaudeCode(() => () => standIn(oldStandInVersion)),
  "claude-code-signed-out": onlyClaudeCode(() => () => standIn(standInVersion, "signed-out")),
  "claude-code-missing-later": onlyClaudeCodeChanging(() => undefined),
  "claude-code-old-later": onlyClaudeCodeChanging(() => standIn(oldStandInVersion)),
  codex: onlyCodex(() => () => codexStandIn(codexStandInVersion)),
  "acp-usage": withAdapters([
    acpAdapter(usageHooks, {
      versions: acpVersions,
      locate: () => acpStandIn({ capabilities: ["resume", "close", "conversation"] }),
    }),
  ]),
  "acp-conversation": withAdapters([
    acpAdapter(conversationHooks, {
      versions: acpVersions,
      locate: () =>
        acpStandIn({ capabilities: ["resume", "close", "conversation", "delete", "image"] }),
    }),
  ]),
  "acp-tools": withAcpTools("resume"),
  "acp-tools-no-http": withAcpTools("no-http"),
  "acp-tools-no-origin": withAcpTools("no-origin"),
  ...Object.fromEntries(
    acpTitleAnswers.map((answer) => ["acp-title-" + answer, withAcpTitle(answer)]),
  ),
  "acp-title-no-model": withAcpTitle("normal", { ...titleHooks, titleModel: undefined }),
  "acp-title-no-setup": withAcpTitle("normal", { ...titleHooks, titleSetup: undefined }),
  "acp-title-no-removal": withAcpTitle("normal", { ...titleHooks, titleDelete: undefined }),
  "every-agent": withAdapters([
    codexAdapter({ locate: () => codexStandIn(codexStandInVersion) }),
    openCodeAdapter({ locate: () => openCodeStandIn() }),
    acpAdapter(antigravity, { locate: () => acpStandIn() }),
    acpAdapter(conversationHooks, {
      versions: acpVersions,
      locate: () =>
        acpStandIn({ capabilities: ["resume", "close", "conversation", "delete", "image"] }),
    }),
    acpAdapter(copilot, {
      locate: () =>
        acpStandIn({
          version: copilotStandInVersion,
          capabilities: ["resume", "close", "conversation", "image", "http", "delete"],
        }),
    }),
    acpAdapter(grok, { locate: () => acpStandIn({ version: grokStandInVersion }) }),
    claudeCodeAdapter({ locate: () => standIn(standInVersion) }),
    piAdapter(() => piStandIn()),
  ]),
  ...Object.fromEntries(
    Object.entries(agentsByCheckState).map(([state, adapters]) => [
      `agents-${state}`,
      withAdapters(adapters),
    ]),
  ),
};

for (const name of [
  "sessions",
  "acp",
  "codex",
  "opencode",
  "pi",
  "small-output",
  "small-total-output",
]) {
  const setup = testSetups[name]!;
  testSetups["flood-" + name] = {
    ...setup,
    handlers(parts) {
      const handlers = setup.handlers(parts);
      let observer: Call["transfers"] | undefined;
      return {
        ...handlers,
        ping: async (params, call) => {
          const result = await handlers.ping(params, call);
          observer ??= call.transfers;
          if (observer === call.transfers) recordReply(parts.home, payloadBytes(parts.home));
          return result;
        },
      };
    },
  };
}
