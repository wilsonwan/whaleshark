import { join } from "node:path";
import { processesWith } from "../apps/desktop/src/ssh/test-support";
import { sshdPath } from "../apps/server/src/phones/test-sshd";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  temporaryFolder,
} from "../apps/server/src/test-support";
import type { Connecting } from "../apps/web/src/other-computers/asking";
import { until } from "./desktop-support";
import { startComputer, startDevice, type Computer, type Device } from "./person-computers";
import { answerCommands, type Commands } from "./phone-commands";

/**
 * Runs real computers with SSH servers and desktop apps for a test of the phone, until the end of
 * stdin.
 */
export async function answerPhoneTest(): Promise<void> {
  const root = await temporaryFolder();
  const computers = new Map<string, Computer>();
  const devices = new Map<string, Device>();
  const attempts = new Map<string, Connecting>();
  const device = (name: string) => devices.get(name)!;
  const computer = (name: string) => computers.get(name)!;
  const commands: Commands = {
    hasSshd: () => sshdPath !== undefined,
    computer: async (name: string, lifetimeMs?: number) => {
      const started = await startComputer(root.path, name, lifetimeMs);
      computers.set(name, started);
      return { socket: join(root.path, name, ".whaleshark/server.sock"), port: started.port };
    },
    hostKey: (name: string) => computer(name).hostKey.trim(),
    letsIn: (name: string) => /^restrict,command=.* whaleshark-phone-/m.test(computer(name).keys()),
    takeOver: (name: string) => computer(name).takeOver(),
    device: async (name: string, knows: string[]) => {
      const known = knows.map(computer);
      const started = await startDevice(root.path, name, { knows: known });
      devices.set(name, started);
      await Promise.all(known.map((one) => started.connected(one)));
    },
    sees: (name: string, other: string) => device(name).sees(computer(other)) !== undefined,
    isConnected: (name: string, other: string) => device(name).isConnected(computer(other)),
    connect: (name: string, other: string) =>
      void attempts.set(name, device(name).others.connect([device(name).sees(computer(other))!])),
    state: (name: string) => attempts.get(name)!.state(),
    compared: (name: string, same: boolean) => attempts.get(name)!.compared(same),
    cards: (name: string) => device(name).others.answering.cards(),
    answer: (name: string, letIn: boolean) => {
      const { answering } = device(name).others;
      return answering.answer(answering.cards()[0]!.id, letIn);
    },
    close: (name: string) => {
      device(name).close();
      devices.delete(name);
    },
  };
  try {
    await answerCommands(commands);
  } finally {
    for (const one of devices.values()) one.close();
    for (const one of computers.values()) one.close();
    killStartedServers();
    await until(() => processesWith(root.path).length === 0, "every process of the test to end");
    await root.remove();
    removeIsolatedEnvironment();
  }
}
