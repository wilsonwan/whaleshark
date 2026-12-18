import { reportFailure } from "./check-failure.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import type { Agent, KnownEvent, Params, SetupRun } from "../packages/protocol/src/index.ts";
import { checkCacheMs } from "../apps/server/src/agent-checks.ts";
import { socketPathFor } from "../apps/server/src/paths.ts";
import {
  CheckView,
  connectToServer,
  ServerLog,
  startServer,
  stopServer,
  waitUntilListening,
} from "./claude-code-check.ts";

export async function chooseSetup(
  agent: Agent,
  install: boolean,
  ask: (prompt: string) => Promise<string>,
  show: (line: string) => void,
  refresh: () => Promise<Agent | undefined>,
): Promise<Params<"agents.setupStart"> | undefined> {
  const data = agent.setup;
  show(`Install ${data?.install?.command ?? "unavailable"}`);
  show(`Sign in with ${data?.signIn?.command ?? "unavailable"}`);
  if (data?.install) show(data.install.docs);
  if (install) {
    if (agent.state !== "missing" || !data?.install?.command) return;
    if ((await ask(`Type install to install ${agent.name} on this machine. `)) !== "install")
      return;
    const current = await refresh();
    if (
      current?.id === agent.id &&
      current.state === "missing" &&
      current.setup?.install?.command === data.install.command
    )
      return { agent: agent.id, action: "install" };
    return;
  }
  if (!data?.signIn || agent.state === "missing" || agent.state === "outdated") return;
  const provider = data.signIn.provider ? await ask("Provider name? ") : undefined;
  if ((await ask(`Type sign in to start signing in to ${agent.name}. `)) !== "sign in") return;
  return { agent: agent.id, action: "signIn", ...(provider !== undefined && { provider }) };
}

class SetupView extends CheckView {
  id?: string;
  finish?: (run: SetupRun) => void;
  override handle(event: KnownEvent) {
    if (event.name === "agents.setupChanged" && event.data.run.state === "running")
      this.id ??= event.data.run.id;
    if (event.name === "agents.setupOutput" && event.data.run === this.id)
      process.stdout.write((event.data.replace ? "\r\x1b[2K" : "") + event.data.text);
    if (
      event.name === "agents.setupChanged" &&
      event.data.run.id === this.id &&
      event.data.run.state !== "running"
    )
      this.finish?.(event.data.run);
  }
}

export async function runSetupCheck(args: string[]) {
  const [name, flag] = args;
  if (
    !name ||
    name.startsWith("-") ||
    args.length > 2 ||
    (flag !== undefined && flag !== "--install") ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY
  ) {
    console.error("Run node scripts/check-agent-setup.ts <agent> [--install] in a terminal.");
    return 2;
  }
  const dir = await mkdtemp(join(tmpdir(), "ws-setup-"));
  const log = new ServerLog();
  const server = startServer(dir, { ...process.env, WHALESHARK_TERMINAL_HOST: "detached" }, log);
  const terminal = createInterface({
    input: process.stdin,
    output: process.stdout,
    historySize: 0,
  });
  let close: (() => void) | undefined;
  const abort = new AbortController();
  const cancel = () => abort.abort();
  terminal.on("SIGINT", cancel);
  terminal.on("close", cancel);
  process.once("SIGTERM", cancel);
  try {
    if (!(await waitUntilListening(server, log, () => abort.signal.aborted))) return 1;
    const view = new SetupView();
    const connection = await connectToServer(socketPathFor(dir), view, "whaleshark-setup-check");
    close = connection.close;
    const { client } = connection;
    const readAgent = async () =>
      (await client.call("agents.list", {})).agents.find((a) => a.id === name);
    const agent = await readAgent();
    const firstRead = performance.now();
    if (!agent) {
      console.error("This server does not offer that agent.");
      return 1;
    }
    const choice = await chooseSetup(
      agent,
      flag === "--install",
      (prompt) => terminal.question(prompt, { signal: abort.signal }),
      console.log,
      async () => {
        const expires = firstRead + checkCacheMs;
        if (performance.now() < expires) console.log("Waiting for the cached check to expire…");
        while (performance.now() < expires) {
          await delay(Math.ceil(expires - performance.now()), undefined, { signal: abort.signal });
        }
        return readAgent();
      },
    );
    if (!choice) {
      console.log("No setup started.");
      return 0;
    }
    const completed = new Promise<SetupRun>((resolve) => {
      view.finish = resolve;
    });
    const stopped = new Promise<undefined>((resolve) =>
      abort.signal.addEventListener("abort", () => resolve(undefined), { once: true }),
    );
    const { run } = await client.call("agents.setupStart", choice);
    view.id = run.id;
    terminal.on("line", (text) => {
      void client.call("agents.setupInput", { run: run.id, text }).catch((caught: unknown) => {
        reportFailure("Sending setup input", caught);
        console.error("Line refused.");
      });
    });
    const ended = await Promise.race([completed, stopped, client.ended.then(() => undefined)]);
    if (!ended) return 1;
    console.log(`\nExit ${ended.exitCode}, check ${ended.check}`);
    return ended.state === "succeeded" ? 0 : 1;
  } catch (caught) {
    reportFailure("Agent setup", caught);
    console.error("The setup check could not finish.");
    return 1;
  } finally {
    process.off("SIGTERM", cancel);
    terminal.close();
    close?.();
    await stopServer(server, "setup");
    await rm(dir, { recursive: true, force: true });
  }
}
