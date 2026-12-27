import type { ListedComputer } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vite-plus/test";
import * as addresses from "../phones/addresses.ts";
import type { ReachedAt } from "../phones/outside.ts";
import { fakeSsh, hostKey } from "../phones/test-phones.ts";
import type { Ssh } from "../phones/ssh.ts";
import { TestClock } from "../test-sessions.ts";
import { temporaryFolder } from "../test-support.ts";
import * as wsl from "../wsl.ts";
import { ComputerDescription, type DescriptionOptions } from "./description.ts";
import { otherComputers } from "./index.ts";
import { OutsideAddresses } from "./outside-store.ts";

const id = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
const tailnetKey = {
  type: "ssh-ed25519",
  encoded: "AAAAC3NzaC1lZDI1NTE5AAAAIAICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIC",
};

let clock: TestClock;
let looks: number;
let network: string;
let folder: string;
let remove: () => Promise<void>;
let shown: { name: string; icon?: string };

beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
  clock = new TestClock();
  looks = 0;
  network = "home";
  shown = { name: "Kiln", icon: "tower" };
});
afterEach(() => remove());

function described(ssh: Partial<Ssh> = {}, options: Partial<DescriptionOptions> = {}) {
  const fake = fakeSsh(ssh);
  const description = new ComputerDescription({
    id,
    user: "sam",
    shown: () => shown,
    ssh: {
      ...fake,
      find: (port, signal) => {
        looks += 1;
        return fake.find(port, signal);
      },
    },
    outside: new OutsideAddresses(folder, () => {}),
    inWindows: false,
    clock,
    log: () => {},
    osRelease: () => "ID=fedora",
    network: () => network,
    ...options,
  });
  const told: (ListedComputer | null)[] = [];
  description.follow((computer) => told.push(computer));
  return { description, told };
}

const kiln: ListedComputer = {
  id,
  name: "Kiln",
  icon: "tower",
  user: "sam",
  addresses: [{ address: "192.168.1.20", port: 22 }],
  hostKeys: [hostKey],
};

async function look(description: ComputerDescription) {
  description.refresh();
  await description.settled();
}

test("a computer says its name, user, addresses and host keys, and tells a change once", async () => {
  const { description, told } = described();
  expect(description.current).toBeNull();
  await look(description);
  expect(told).toEqual([kiln]);
  shown = { name: "Oven" };
  description.shownChanged();
  description.shownChanged();
  const { icon: _, ...plain } = kiln;
  expect(told).toEqual([kiln, { ...plain, name: "Oven" }]);
});

test("it looks again only when something may have changed", async () => {
  const { description } = described();
  await look(description);
  await look(description);
  clock.advance(60_000);
  await look(description);
  expect(looks).toBe(1);
  network = "train";
  await look(description);
  expect(looks).toBe(2);
  clock.advance(61 * 60_000);
  await look(description);
  expect(looks).toBe(3);
});

test("address replies pick up a move before the next network check and wait for one in progress", async () => {
  let address = "192.168.1.20";
  const inWsl = vi.spyOn(wsl, "runsInWsl").mockReturnValue(false);
  onTestFinished(() => inWsl.mockRestore());
  const own = vi.spyOn(addresses, "ownNetwork").mockImplementation(() => address);
  onTestFinished(() => own.mockRestore());
  const ssh = fakeSsh({
    reachable: async (port) => [{ address, port, keys: [hostKey], tailnet: false }],
  });
  const others = otherComputers({
    id,
    clock,
    dataDir: folder,
    shown: () => shown,
    account: { ssh, user: "sam" },
    log: () => {},
  });
  onTestFinished(() => others.stop());
  others.onChanged(() => {});
  expect(await others.addresses()).toEqual(kiln.addresses);
  clock.advance(4_999);
  address = "10.0.0.20";
  expect(await others.addresses()).toEqual([{ address, port: 22 }]);
  address = "10.0.0.21";
  clock.advance(1);
  expect(await others.addresses()).toEqual([{ address, port: 22 }]);
});

test("whoever listens hears soon where the computer is after its network changed", async () => {
  let address = "192.168.1.20";
  const { description, told } = described({
    reachable: async (port) => [{ address, port, keys: [hostKey], tailnet: false }],
  });
  clock.advance(5_000);
  expect(looks).toBe(0);
  await look(description);
  clock.advance(5_000);
  expect(looks).toBe(1);
  address = "10.0.0.20";
  network = "work";
  clock.advance(5_000);
  await description.settled();
  expect(told.map((computer) => computer?.addresses[0]?.address)).toEqual([
    "192.168.1.20",
    "10.0.0.20",
  ]);
  description.stop();
  expect(clock.pending).toBe(0);
});

test("the tailnet comes first, and every host key it shows is there", async () => {
  const { description } = described({
    reachable: async (port) => [
      { address: "192.168.1.20", port, keys: [hostKey], tailnet: false },
      { address: "100.101.102.103", port, keys: [tailnetKey], tailnet: true },
    ],
  });
  await look(description);
  expect(description.current).toMatchObject({
    addresses: [
      { address: "100.101.102.103", port: 22 },
      { address: "192.168.1.20", port: 22 },
    ],
    hostKeys: [tailnetKey, hostKey],
  });
});

test("an address from outside is listed only with this computer's own key, and is kept", async () => {
  const { description } = described();
  await look(description);
  const other: ReachedAt = { host: "fake.example", port: 22, keys: [tailnetKey] };
  description.reached(other);
  await description.settled();
  expect(description.current).toEqual(kiln);
  description.reached({ host: "kiln.example", port: 2222, keys: [hostKey] });
  await description.settled();
  const addresses = [{ address: "kiln.example", port: 2222 }, kiln.addresses[0]!];
  expect(description.current).toEqual({ ...kiln, addresses });

  const { description: restarted } = described();
  await look(restarted);
  expect(restarted.current?.addresses).toEqual(addresses);
});

test("a computer that cannot be reached says why and what to do", async () => {
  const none = described({ find: async () => undefined });
  await look(none.description);
  expect(none.description.current).toMatchObject({
    addresses: [],
    hostKeys: [],
    closed:
      "Kiln has no SSH server running. Run this there: sudo dnf install -y openssh-server && sudo systemctl enable --now sshd",
  });
  const alone = described({ reachable: async () => [] });
  await look(alone.description);
  expect(alone.description.current?.closed).toMatch(/^Kiln has no address/);
});

test("what is known stays while the SSH server takes no connections", async () => {
  let blocked = false;
  const { description, told } = described({
    find: async () =>
      blocked ? "blocked" : { host: "127.0.0.1", port: 22, software: "OpenSSH_10.0" },
  });
  await look(description);
  blocked = true;
  clock.advance(61 * 60_000);
  await look(description);
  expect(told).toEqual([kiln]);
});

test("a Windows computer is where its door is, and says so when there is none", async () => {
  const asked: (number | undefined)[] = [];
  const { description, told } = described(
    {
      find: async (port) => {
        asked.push(port);
        return { host: "127.0.0.1", port: port ?? 22, software: "OpenSSH_10.0" };
      },
    },
    { inWindows: true },
  );
  await look(description);
  expect(told).toEqual([]);
  description.door({ port: 28222, addresses: ["100.101.102.103", "192.168.1.20"] });
  await description.settled();
  expect(asked.at(-1)).toBe(28223);
  expect(description.current).toMatchObject({
    addresses: [
      { address: "100.101.102.103", port: 28222 },
      { address: "192.168.1.20", port: 28222 },
    ],
    hostKeys: [hostKey],
  });
  description.door(null);
  await description.settled();
  expect(description.current).toMatchObject({
    addresses: [],
    closed: expect.stringMatching(/^Kiln lets no other device in yet/),
  });
});

test("a name is one line of visible text", async () => {
  shown = { name: "Kiln\u202e\n2 " };
  const { description } = described();
  await look(description);
  expect(description.current?.name).toBe("Kiln 2");
});
