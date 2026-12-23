import { join } from "node:path";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  startListening,
  temporaryFolder,
  type ServerProcess,
} from "../apps/server/src/test-support";
import { answerCommands, type Commands } from "./phone-commands";
import { desktopApp } from "./saved-settings-app";

/** Runs real servers and one desktop app for a test of the phone, until the end of stdin. */
export async function answerPhoneTest(): Promise<void> {
  const folder = await temporaryFolder();
  const socketOf = (computer: string) => join(folder.path, computer, "server.sock");
  const desk = desktopApp(socketOf);
  const servers = new Map<string, ServerProcess>();
  const leaves = new Map<string, () => void>();
  const commands: Commands = {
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
    await answerCommands(commands);
  } finally {
    desk.close();
    killStartedServers();
    await folder.remove();
    removeIsolatedEnvironment();
  }
}
