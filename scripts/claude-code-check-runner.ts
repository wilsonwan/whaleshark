import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants, tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { socketPathFor } from "../apps/server/src/paths.ts";
import {
  logsFolderName,
  rawLogFileName,
  rotatedRawLogFileName,
} from "../apps/server/src/raw-log.ts";
import type { ClientConnection } from "../packages/protocol/src/index.ts";
import {
  trustProjectFiles,
  claudeCodeAgent,
  notesFileName,
  notesText,
  oneLine,
  readRawLog,
  tallyDropped,
  summariseOrder,
  permissionModesSeen,
  controlRequestTypes,
  ServerLog,
  type CheckResult,
  checkUsage,
  checkModel,
  requireModel,
  UnknownModel,
  CheckView,
  runTitleCheck,
  runChecks,
  runResumeCheck,
  runModeChecks,
  type TrustFixture,
  runTrustCheck,
  formatReport,
  sdkVersionFrom,
  readOptional,
  fileExists,
  addCounts,
  type CheckOptions,
  stopSignals,
  type RunningServer,
  startServer,
  waitUntilListening,
  stopServer,
  connectToServer,
} from "./claude-code-check.ts";
import {
  claudeProjectsFolder,
  conversationProjectFiles,
  countSessionFiles,
  observeModels,
  runConversationChecks,
} from "./claude-code-conversation-check.ts";

export async function runClaudeCodeCheck(options: CheckOptions = {}): Promise<number> {
  const out = options.out ?? ((line) => console.log(line));
  const signals = options.signals ?? process;
  const env = options.env ?? process.env;
  const model = checkModel(env, out);
  if (model === false) return 1;
  let view = new CheckView(model);
  let log = new ServerLog();
  let claudeCodeVersion: string | undefined;
  let interrupted: NodeJS.Signals | undefined;
  const current: { server?: RunningServer } = {};
  let tempRoot: string | undefined;
  const onSignal = (signal: NodeJS.Signals) => {
    interrupted ??= signal;
    view.abort(`received ${signal}`);
    if (current.server?.running) current.server.child.kill("SIGTERM");
  };
  for (const signal of stopSignals) signals.on(signal, onSignal);
  const interruptedCode = () => 128 + (interrupted ? constants.signals[interrupted] : 0);
  let connection: { client: ClientConnection; close: () => void } | undefined;
  const startListening = async (dataDir: string): Promise<RunningServer | undefined> => {
    const started = startServer(dataDir, env, log);
    current.server = started;
    const listening = await waitUntilListening(started, log, () => interrupted !== undefined);
    if (listening) return started;
    if (!interrupted) {
      out("The server did not start listening. The end of its log:");
      for (const line of log.tail()) out(`  ${line}`);
    }
    return undefined;
  };
  try {
    tempRoot = await mkdtemp(join(options.root ?? tmpdir(), "ws-cc-"));
    const dataDir = join(tempRoot, "data");
    const project = join(tempRoot, "project");
    await mkdir(dataDir);
    await mkdir(project);
    await writeFile(join(project, notesFileName), notesText);
    const probeFolder = join(tempRoot, "probe-files");
    const fixture: TrustFixture = {
      project: join(tempRoot, "trust-project"),
      hookFile: join(probeFolder, "hook-ran"),
      mcpFile: join(probeFolder, "mcp-ran"),
    };
    await mkdir(probeFolder);
    await writeTrustProject(fixture);
    const rawLogFiles = () =>
      Promise.all(
        [rotatedRawLogFileName, rawLogFileName].map((name) =>
          readOptional(join(dataDir, logsFolderName, name)),
        ),
      ).then((texts) => texts.filter((text) => text !== undefined));
    const conversationProject = join(tempRoot, "conversation-project");
    await mkdir(conversationProject);
    for (const [name, text] of Object.entries(conversationProjectFiles())) {
      await writeFile(join(conversationProject, name), text);
    }
    const settingSources = new Map<string, number>();
    const notes: string[] = [];
    const conversation: string[] = [];
    if (options.adapter) {
      conversation.push(
        `the steer priority the adapter used: ${options.adapter.steerPriority}`,
        `the interrupt option the adapter used: ${JSON.stringify(options.adapter.interruptOptions)}`,
      );
    }

    const first = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!first) return 1;

    connection = await connectToServer(socketPathFor(dataDir), view);
    const results: CheckResult[] = [];
    let session: string;
    try {
      const sessionFiles = () => countSessionFiles(claudeProjectsFolder(env));
      const listing =
        model && !options.usageOnly && !options.subagentsOnly
          ? await observeModels(connection.client, sessionFiles)
          : undefined;
      if (listing) {
        if (!listing.models.some((m) => m.id === model))
          throw new UnknownModel("Unknown CHECK_MODEL for " + claudeCodeAgent + ": " + model);
        if (!listing.check.passed) throw new Error(listing.check.reason);
      } else await requireModel(connection.client, claudeCodeAgent, model);
      const run = await runChecks(connection.client, view, project, {
        usageOnly: options.usageOnly,
        subagentsOnly: options.subagentsOnly,
        timing: options.timing,
        announce: (name) => out(`Running ${name}`),
      });
      results.push(...run.results);
      session = run.session;
      if (!options.usageOnly && !options.subagentsOnly) {
        const announce = (name: string) => out(`Running ${name}`);
        results.push(
          ...(await runModeChecks(connection.client, view, run.project, {
            timing: options.timing,
            announce,
          })),
        );
        results.push(
          await runTitleCheck(connection.client, view, run.project, {
            timing: options.timing,
            announce,
          }),
        );
        const trust = await runTrustCheck(
          connection.client,
          view,
          fixture,
          { exists: fileExists, rawLog: rawLogFiles },
          { timing: options.timing, announce },
        );
        results.push(...trust.results);
        notes.push(...trust.notes);
        const conversationRun = await runConversationChecks(
          connection.client,
          view,
          { project: conversationProject },
          { sessionFiles, listing },
          { timing: options.timing, announce },
        );
        results.push(...conversationRun.results);
        conversation.push(...conversationRun.notes);
      }
    } catch (error) {
      if (interrupted) return interruptedCode();
      out(
        `The check could not run: ${error instanceof Error ? oneLine(error.message) : "unknown"}`,
      );
      return 1;
    }
    connection.close();
    connection = undefined;

    results.push(await stopServer(first, "the server stops on SIGTERM"));
    if (options.subagentsOnly) {
      for (const check of results) out(check.name + " — " + check.reason);
      return results.every((check) => check.passed) ? 0 : 1;
    }
    if (interrupted) return interruptedCode();
    claudeCodeVersion = log.claudeCodeVersion;
    addCounts(settingSources, log.settingSources);

    view = new CheckView(model);
    log = new ServerLog();
    const second = await startListening(dataDir);
    if (interrupted) return interruptedCode();
    if (!second) return 1;
    connection = await connectToServer(socketPathFor(dataDir), view);
    try {
      results.push(
        await runResumeCheck(connection.client, view, session, {
          timing: options.timing,
          announce: (name) => out(`Running ${name}`),
        }),
      );
    } catch (error) {
      if (interrupted) return interruptedCode();
      out(
        `The check could not run: ${error instanceof Error ? oneLine(error.message) : "unknown"}`,
      );
      return 1;
    }
    connection.close();
    connection = undefined;

    results.push(await stopServer(second, "the server stops on SIGTERM after the restart"));
    if (interrupted) return interruptedCode();
    claudeCodeVersion ??= log.claudeCodeVersion;
    addCounts(settingSources, log.settingSources);

    const reading = readRawLog(await rawLogFiles());
    if (options.usageOnly) {
      const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
      try {
        results.push(checkUsage(db, session, reading.messages));
      } finally {
        db.close();
      }
    }
    const sdkVersion = sdkVersionFrom((await readOptional(sdkPackagePath)) ?? "");
    for (const line of formatReport({
      claudeCodeVersion,
      sdkVersion,
      results,
      order: summariseOrder(reading.messages),
      reading,
      tally: tallyDropped(reading.messages),
      modes: permissionModesSeen(reading.messages),
      settingSources,
      controlRequests: controlRequestTypes(reading.messages),
      notes,
      conversation,
    })) {
      out(line);
    }
    return results.every((check) => check.passed) ? 0 : 1;
  } finally {
    connection?.close();
    if (current.server?.running) {
      current.server.child.kill("SIGKILL");
      await current.server.exited;
    }
    if (tempRoot !== undefined) await rm(tempRoot, { recursive: true, force: true });
    for (const signal of stopSignals) signals.off(signal, onSignal);
  }
}

const sdkPackagePath = new URL(
  "../apps/server/node_modules/@anthropic-ai/claude-agent-sdk/package.json",
  import.meta.url,
);

async function writeTrustProject(fixture: TrustFixture): Promise<void> {
  const files = trustProjectFiles(fixture.hookFile, fixture.mcpFile);
  for (const [relative, text] of Object.entries(files)) {
    const path = join(fixture.project, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
}
