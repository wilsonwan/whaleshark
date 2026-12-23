import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import { desktopApp } from "./saved-settings-app";

/**
 * Runs real servers and one desktop app for a test of the phone. Each line of stdin is a JSON array
 * of a command and its arguments, and gets one line of stdout with its `value` or `error`. The end
 * of stdin ends everything it started.
 */
export async function answerPhoneTest(): Promise<void> {
  const folder = await temporaryFolder();
  const socketOf = (computer: string) => join(folder.path, computer, "server.sock");
  const desk = desktopApp(socketOf);
  const servers = new Map<string, ServerProcess>();
  const leaves = new Map<string, () => void>();
  const commands: Record<string, (...args: never[]) => unknown> = {
    start: async (computer: string) => {
      servers.set(computer, await startListening(join(folder.path, computer)));
      return socketOf(computer);
    },
    stop: async (computer: string) => {
      const server = servers.get(computer)!;
      server.child.kill("SIGTERM");
      await server.exited;
    },
    log: (computer: string) => servers.get(computer)!.stderr(),
    connect: (computer: string) => void leaves.set(computer, desk.connect(computer)),
    leave: (computer: string) => leaves.get(computer)!(),
    change: (name: string, value: unknown) => desk.kept.change(name, value),
    kept: () => Object.fromEntries(desk.kept.names().map((name) => [name, desk.value(name)])),
    inStep: (computer: string) => desk.sync.inStep(computer).state,
  };
  try {
    for await (const line of createInterface({ input: process.stdin })) {
      const [command, ...args] = JSON.parse(line) as [string, ...never[]];
      let answer: object;
      try {
        answer = { value: (await commands[command]!(...args)) ?? null };
      } catch (error) {
        answer = { error: String(error) };
      }
      process.stdout.write(`${JSON.stringify(answer)}\n`);
    }
  } finally {
    desk.close();
    killStartedServers();
    await folder.remove();
    removeIsolatedEnvironment();
  }
}
