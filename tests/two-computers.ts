import { once } from "node:events";
import { createServer, type AddressInfo, type Server } from "node:net";
import { afterAll, afterEach, beforeEach } from "vite-plus/test";
import { processesWith } from "../apps/desktop/src/ssh/test-support";
import {
  killStartedServers,
  removeIsolatedEnvironment,
  temporaryFolder,
} from "../apps/server/src/test-support";
import type { Connecting } from "../apps/web/src/other-computers/asking";
import { until } from "./desktop-support";
import {
  startComputer,
  startDevice,
  type Computer,
  type Device,
  type DeviceOptions,
} from "./person-computers";

export let root: string;
let removeRoot: () => Promise<void>;
export let one: Computer;
export let two: Computer;
let computers: Computer[];
let devices: Device[];
let traps: Server[];

/** Before each test two computers, Lathe and Kiln, and after it the end of all that it started. */
export function useTwoComputers(): void {
  beforeEach(async () => {
    ({ path: root, remove: removeRoot } = await temporaryFolder());
    devices = [];
    traps = [];
    computers = await Promise.all([startComputer(root, "Lathe"), startComputer(root, "Kiln")]);
    [one, two] = computers as [Computer, Computer];
  });

  afterEach(async () => {
    for (const device of devices) device.close();
    for (const computer of computers) computer.close();
    for (const server of traps) server.close();
    killStartedServers();
    await until(() => processesWith(root).length === 0, "every process of the test to end");
    await removeRoot();
  });
  afterAll(removeIsolatedEnvironment);
}

export async function device(name: string, options: DeviceOptions) {
  const started = await startDevice(root, name, options);
  devices.push(started);
  return started;
}

/** Device A has access to both computers, and device B only to Lathe. */
export async function twoDevices(
  more: { a?: Partial<DeviceOptions>; b?: Partial<DeviceOptions> } = {},
) {
  const a = await device("Anvil", { knows: [one, two], ...more.a });
  const b = await device("Bellows", { knows: [one], ...more.b });
  await Promise.all([
    ...(more.a?.knows ?? [one, two]).map((computer) => a.connected(computer)),
    b.connected(one),
  ]);
  return { a, b };
}

export async function listed(on: Device, computer: Computer) {
  await until(() => !!on.sees(computer), `${on.name} to see ${computer.name}`);
  return on.sees(computer)!;
}

export const keyOf = ({ hostKey }: Computer) => {
  const [type = "", encoded = ""] = hostKey.trim().split(" ");
  return { type, encoded };
};

export const step = (connecting: Connecting, wanted: string) =>
  until(() => connecting.state().step === wanted, `the step ${wanted}`, 30_000);

export async function numberOn(connecting: Connecting): Promise<string> {
  const read = () => {
    const state = connecting.state();
    return state.step === "asking" ? state.number : undefined;
  };
  await until(() => read() !== undefined, "the number", 30_000);
  return read()!;
}

export async function cardOn(on: Device) {
  await until(() => on.others.answering.cards().length > 0, `a card on ${on.name}`);
  return on.others.answering.cards()[0]!;
}

/** The person sees the same number on the other device, and says so on the asking one. */
export async function confirm(connecting: Connecting) {
  await step(connecting, "comparing");
  connecting.compared(true);
  await step(connecting, "ended");
}

export async function ask(b: Device, computer = two) {
  const connecting = b.others.connect([await listed(b, computer)]);
  return { connecting, number: await numberOn(connecting) };
}

export async function addComputer(name: string, lifetimeMs?: number): Promise<Computer> {
  const computer = await startComputer(root, name, lifetimeMs);
  computers.push(computer);
  return computer;
}

/** Puts a computer where a request ends this long after it was made in the place of Lathe. */
export async function shortenRequestsOnLathe(lifetimeMs: number): Promise<void> {
  one.close();
  one = await addComputer("Drill", lifetimeMs);
}

export function leave(gone: Device): void {
  gone.close();
  devices = devices.filter((device) => device !== gone);
}

export const falseKeys = [
  { type: "ssh-ed25519", encoded: Buffer.from("another computer").toString("base64") },
];

/** An address that counts who connects to it. */
export async function trap() {
  let count = 0;
  const server = createServer((socket) => {
    count++;
    socket.destroy();
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  traps.push(server);
  const { port } = server.address() as AddressInfo;
  return { addresses: [{ address: "127.0.0.1", port }], count: () => count };
}
