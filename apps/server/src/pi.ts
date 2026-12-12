import type { AgentAdapter, AdapterOpenOptions, AdapterSession } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import { killGraceMs, killProcessGroup, startAgentProcess } from "./agent-process.ts";
import { quote } from "./log.ts";
import { PiConversation } from "./pi-conversation.ts";
import { checkPi, installedPi, piArguments, piVersion, type PiProgram } from "./pi-program.ts";
import { PiLines } from "./pi-rpc.ts";
import { systemSessionClock, type SessionClock } from "./timeline.ts";

export function piAdapter(
  locate: (env: AgentEnvironment) => PiProgram | undefined = installedPi,
  clock: SessionClock = systemSessionClock,
): AgentAdapter {
  return {
    id: "pi",
    name: "Pi",
    setup: {
      install: {
        command: "curl -fsSL https://pi.dev/install.sh | sh",
        docs: "https://docs.pi.dev/latest/quickstart",
      },
      signIn: { program: locate, args: ["auth", "login", "{provider}", "--no-browser"] },
    },
    permissionModes: [{ mode: "full-access", enforcedBy: "agent" }],
    capabilities: {
      models: false,
      compact: false,
      contextUsage: false,
      steer: false,
      images: false,
      files: false,
      commands: false,
    },
    listModels: async () => [],
    check: (options) => checkPi(locate(options.env), options, clock),
    async open(open) {
      const checked = await piVersion(locate(open.env), open.env, clock);
      if (checked.state !== "ready") throw new Error(checked.message);
      const { program, version } = checked;
      open.log(
        `Starting Pi ${version} at ${quote(program.command, 1024)} for session ${open.sessionId}`,
      );
      return startPi(open, program, clock);
    },
  };
}

async function startPi(
  open: AdapterOpenOptions,
  program: PiProgram,
  clock: SessionClock,
): Promise<AdapterSession> {
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  const lines = new PiLines(
    (line) => conversation.line(line),
    (bytes) => {
      open.rawLog(`(Pi record of ${bytes} bytes left out)`);
      open.drop("a Pi record over 16 MiB");
    },
  );
  const process = await startAgentProcess({
    ...open,
    command: program.command,
    args: [...program.args, ...piArguments(open)],
    onOutput: (text) => lines.push(text),
    onStderr: (line) => conversation.stderr(line),
    onExit: (exit) => {
      lines.end();
      conversation.exited(exit);
      end();
    },
  });
  let closing: Promise<void> | undefined;
  const conversation = new PiConversation(open, process.stdin, clock, () => void close());

  function close() {
    closing ??= shutdown();
    return closing;
  }

  async function shutdown() {
    conversation.close();
    process.stdin.end();
    const timer = setTimeout(() => {
      if (process.pid !== undefined) killProcessGroup(process.pid);
    }, killGraceMs);
    await ended;
    clearTimeout(timer);
    await process.close();
  }

  return {
    startTurn: (text) => conversation.start(text),
    interrupt: () => conversation.interrupt(),
    steer() {},
    answer() {},
    compact() {},
    setMode: async () => ({ outcome: "switched" }),
    setModel: async () => ({
      outcome: "refused",
      text: "Pi does not switch its model through Whaleshark yet.",
    }),
    close,
  };
}
