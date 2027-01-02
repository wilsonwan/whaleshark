import { piCli } from "./cli-files.ts";
import { nodeForPi, nodeForPiWords } from "./agent-setup/pi-node.ts";
import { piSkills } from "./skills/folders.ts";
import { piProviders } from "./agent-setup/pi-providers.ts";
import { piBranchName, piTitle } from "./pi-title.ts";
import { extensionExists, giveTools, piExtension, speedControl } from "./pi-grant.ts";
import { PiOutput } from "./pi-output.ts";
import { listPiModels, piDefaults } from "./pi-models.ts";
import {
  prepareCopy,
  OnlyToolsError,
  type AgentAdapter,
  type CheckOptions,
  type AdapterOpenOptions,
  type AdapterSession,
} from "./adapter.ts";
import type { Programs } from "./program.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { killGraceMs, startAgentProcess } from "./agent-process.ts";
import { PiConversation } from "./pi-conversation.ts";
import {
  checkPi,
  installedPi,
  piArguments,
  piEnvironment,
  piFolder,
  piVersion,
  refreshPiModels,
  type PiProgram,
} from "./pi-program.ts";
import { PiLines } from "./pi-rpc.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

function catalogueEnvironment(input: Pick<CheckOptions, "env" | "refreshCatalogue">) {
  const env = piEnvironment(input.env);
  return input.refreshCatalogue === false ? { ...env, PI_OFFLINE: "1" } : env;
}

export function piAdapter(
  locate: (env: AgentEnvironment, system?: Programs) => PiProgram | undefined = installedPi,
  clock: SessionClock = systemSessionClock,
): AgentAdapter {
  return {
    id: "pi",
    name: "Pi",
    canResumeInAnotherFolder: false,
    setup: {
      install: {
        command: "curl -fsSL https://pi.dev/install.sh | sh",
        docs: "https://docs.pi.dev/latest/quickstart",
        update: ["update"],
        before: nodeForPi,
        preparation: nodeForPiWords,
        // With its folder first on `PATH`, Pi's installer does not ask whether to add it.
        windows: {
          command: "irm https://pi.dev/install.ps1 | iex",
          before: '$env:Path = "$env:USERPROFILE\\.pi\\agent\\bin;$env:Path"',
        },
      },
      signIn: {
        program: locate,
        providers: { canAdd: true, manage: piProviders },
        apiKeyArgs: ["auth", "login", "{provider}", "--api-key"],
        args: ["auth", "login", "{provider}", "--no-browser"],
        commonProviders: [
          { id: "anthropic", name: "Anthropic" },
          { id: "openai-codex", name: "ChatGPT" },
          { id: "github-copilot", name: "GitHub Copilot" },
          { id: "google", name: "Google Gemini", apiKey: true },
          { id: "openrouter", name: "OpenRouter", apiKey: true },
        ],
      },
    },
    permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    agentDesktops: true,
    tools: "http",
    copies: true,
    copiesStartCold: true,
    onlyTools: true,
    capabilities: {
      models: true,
      compact: true,
      contextUsage: true,
      limits: false,
      limitStop: false,
      spendReset: false,
      subagents: false,
      stopSubagent: false,
      relayedServers: true,
      steer: true,
      images: true,
      files: true,
      audio: false,
      commands: true,
    },
    skills: piSkills(piFolder),
    async title(input) {
      const options = { ...input, env: catalogueEnvironment(input) };
      const checked = await piVersion(locate(options.env), options.env, clock, options.signal);
      if (checked.state !== "ready") throw new Error(checked.message);
      return piTitle(checked.program, options, clock);
    },
    async branchName(input) {
      const options = { ...input, env: catalogueEnvironment(input) };
      const checked = await piVersion(locate(options.env), options.env, clock, options.signal);
      if (checked.state !== "ready") throw new Error(checked.message);
      return piBranchName(checked.program, options, clock);
    },
    usesInheritedModel: true,
    cli: piCli,
    async listModels(input) {
      const options = { ...input, env: catalogueEnvironment(input) };
      const program = locate(options.env);
      if (!program) throw new Error("Pi is not installed.");
      if (input.refreshCatalogue !== false) await refreshPiModels(program, options, clock);
      return listPiModels(program, options, clock);
    },
    async check(input, onModels) {
      const options = { ...input, env: catalogueEnvironment(input) };
      const program = locate(options.env, options.system);
      const checked = await checkPi(program, options, clock);
      if (!program || (checked.state !== "ready" && checked.state !== "signed-out")) return checked;
      const { version } = checked;
      try {
        const models = await listPiModels(program, options, clock);
        if (models.length) {
          onModels?.(models);
          return { state: "ready", version };
        }
      } catch {
        return checked;
      }
      return checked.state === "signed-out"
        ? checked
        : { state: "signed-out", version, message: "You are not signed in to Pi." };
    },
    async open(input) {
      const open = { ...input, env: catalogueEnvironment(input) };
      const checked = await piVersion(locate(open.env), open.env, clock, open.openingSignal);
      open.openingSignal?.throwIfAborted();
      if (checked.state !== "ready") throw new Error(checked.message);
      const { program, version } = checked;
      open.log(
        `Starting Pi ${version} at ${open.clean.quote(program.command, 1024)} for session ${open.sessionId}`,
      );
      return startPi(open, program, clock);
    },
  };
}

async function startPi(
  { tools, ...open }: AdapterOpenOptions,
  program: PiProgram,
  clock: SessionClock,
): Promise<AdapterSession> {
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  const extension = extensionExists(piExtension) ? piExtension : undefined;
  const output = tools && new PiOutput(tools.token, open.report);
  const lines = new PiLines(
    (line) => conversation.line(line),
    (bytes) => {
      open.rawLog(`(Pi record of ${bytes} bytes left out)`);
      open.drop("a Pi record over 16 MiB");
    },
  );
  function stderr(line: string) {
    open.rawLog("stderr: " + line);
    conversation.stderr(line);
  }
  const process = await startAgentProcess({
    ...open,
    clock,
    command: program.command,
    args: [...program.args, ...piArguments(open), ...(extension ? ["--extension", extension] : [])],
    env: { ...open.env, WHALESHARK_PI_SPEED: extension ? "1" : "0" },
    extraPipe: !!extension,
    controlPipe: !!extension,
    rawLog: (line) => {
      if (output && line.startsWith("stderr: ")) {
        for (const part of output.stderr(line.slice("stderr: ".length))) stderr(part);
      } else open.rawLog(output?.scrub(line) ?? line);
    },
    onOutput: (text) => lines.push(text),
    onStderr: output ? undefined : (line) => conversation.stderr(line),
    onExit: (exit) => {
      lines.end();
      const tail = output?.endStderr();
      if (tail) stderr(tail);
      conversation.exited(exit);
      end();
    },
  });
  if (!tools) process.extraPipe?.end();
  let closing: Promise<void> | undefined;
  const controller = new AbortController();
  const handover =
    tools && process.extraPipe
      ? giveTools(
          process.extraPipe,
          tools,
          clock,
          (name) =>
            open.report({
              type: "item-added",
              key: "mcp-" + name,
              content: {
                kind: "notice",
                text:
                  "Pi could not register the MCP server " +
                  name +
                  ". The name may already be in use.",
              },
            }),
          open.onlyTools && tools.preAllowed,
        )
      : Promise.resolve(false);
  const conversation = new PiConversation(
    {
      ...open,
      speed: speedControl(process.controlPipe, clock),
      report: output ? (event) => output.report(event) : open.report,
    },
    process.stdin,
    clock,
    () => void close(),
    (model) =>
      piDefaults(
        program,
        { env: open.env, clean: open.clean, signal: controller.signal },
        clock,
        model,
      ),
    tools && {
      output: output!,
      release: tools.release,
      handover,
    },
  );

  function close() {
    closing ??= shutdown();
    return closing;
  }

  async function shutdown() {
    controller.abort();
    conversation.close();
    process.extraPipe?.destroy();
    const timer = clock.setTimeout(() => {
      process.force();
    }, killGraceMs);
    await ended;
    clock.clearTimeout(timer);
    await process.close();
  }

  if (open.onlyTools)
    await prepareCopy(open.openingSignal, close, async () => {
      if (await handover) return;
      await close();
      throw new OnlyToolsError("Pi", "Pi did not show that it uses only the reading tools");
    });

  return {
    get closing() {
      return closing !== undefined;
    },
    startTurn: (text, attachments, _messageStart, restartContext) =>
      conversation.start(text, attachments, restartContext),
    whenTurnStarts: (started) => conversation.whenTurnStarts(started),
    interrupt: () => conversation.interrupt(),
    steer: (key, text, attachments) => conversation.steer(key, text, attachments),
    answer: (key, answer) => conversation.answer(key, answer),
    compact: () => conversation.compact(),
    setMode: async () => ({ outcome: "switched" }),
    setModel: (model, level, _ultracode, fast) => conversation.setModel(model, level, fast),
    close,
  };
}
