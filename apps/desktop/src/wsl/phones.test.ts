import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import { join } from "node:path";
import type { ForwardEndpoint, ForwardHandle } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { temporaryFolder } from "../ssh/test-support";
import { LinuxPhones, type DoorReply } from "./phones";
import {
  installPhoneSshScript,
  noSuchUser,
  portTaken,
  removePhoneSshScript,
  userNameScript,
} from "./phone-ssh";
import { ids } from "./test-support";

let folder: string;
let remove: () => Promise<void>;
let closing: (() => void)[] = [];
beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
});
afterEach(async () => {
  for (const close of closing.splice(0)) close();
  await remove();
});

type State = Parameters<Parameters<Options["connection"]["onStateChange"]>[0]>[0];
type Options = ConstructorParameters<typeof LinuxPhones>[0];
const connected = { state: "connected" } as State;
const offline = { state: "offline" } as unknown as State;

/** A server that says how many phones it lets in, and a Linux that runs no script. */
function fixture({ count = 0, port = 0 } = {}) {
  const scripts: string[] = [];
  const answers: Partial<Record<string, { exitCode: number; output?: string }>> = {};
  const logs: string[] = [];
  const opened: { endpoint: ForwardEndpoint; finish: (code: "ok" | "connect_failed") => void }[] =
    [];
  const world = {
    count,
    state: connected,
    older: false,
    addresses: [{ address: "192.168.1.20", tailnet: false }],
    chosen: ids.ubuntu,
  };
  let changed = (_: State) => {};
  let counted = (_: number) => {};
  const connection: Options["connection"] = {
    get state() {
      return world.state;
    },
    get openPhones() {
      if (world.older || world.state !== connected) return undefined;
      return (endpoint: ForwardEndpoint): ForwardHandle => {
        let finish!: (code: "ok" | "connect_failed") => void;
        const result = new Promise<"ok" | "connect_failed">((resolve) => (finish = resolve));
        opened.push({ endpoint, finish });
        return { result, reset: () => endpoint.destroy() };
      };
    },
    onStateChange: (listener) => {
      changed = listener;
      return () => {};
    },
    onPhones: (listener) => {
      counted = listener;
      return () => {};
    },
    request: async () =>
      ({
        outcome: "result",
        result: { phones: Array.from({ length: world.count }) },
      }) as unknown as Awaited<ReturnType<Options["connection"]["request"]>>,
  };
  const linux: Options["linux"] = {
    get state() {
      return { systems: [], chosen: world.chosen };
    },
    run: async (script, { input, root }) => {
      const name =
        script === userNameScript
          ? "name"
          : script === installPhoneSshScript
            ? `install ${input?.trim()}`
            : script === removePhoneSshScript
              ? "remove"
              : "other";
      expect(root ?? false).toBe(name !== "name");
      scripts.push(name);
      const { exitCode, output = "WHALESHARK-USER sam\n" } = answers[name] ?? { exitCode: 0 };
      return { kind: "done", output: `hello\n${output}`, exitCode };
    },
  };
  const make = () => {
    const phones = new LinuxPhones({
      linux,
      connection,
      folder,
      log: (line) => logs.push(line),
      port,
      addresses: async () => world.addresses,
    });
    closing.push(() => phones.close());
    return phones;
  };
  return {
    world,
    scripts,
    answers,
    logs,
    opened,
    make,
    phones: make(),
    become: (state: State) => {
      world.state = state;
      changed(state);
    },
    letIn: (now: number) => {
      world.count = now;
      counted(now);
    },
  };
}

const message = (reply: DoorReply) => ("message" in reply ? reply.message : "a door");
const kept = () =>
  existsSync(join(folder, "linux-phones.json"))
    ? (JSON.parse(readFileSync(join(folder, "linux-phones.json"), "utf8")) as object)
    : undefined;

test("the door is open while a code is shown or a phone is let in, and no longer", async () => {
  const { phones, scripts, letIn } = fixture();
  expect(phones.door.state).toBe("closed");
  const reply = await phones.prepare();
  expect(reply).toEqual({
    door: { port: phones.door.port, addresses: [{ address: "192.168.1.20", tailnet: false }] },
  });
  expect(phones.door.state).toBe("open");
  expect(scripts).toEqual(["name", "install sam"]);
  letIn(1);
  phones.done();
  expect(phones.door.state).toBe("open");
  letIn(0);
  await vi.waitFor(() => expect(scripts).toEqual(["name", "install sam", "remove"]));
  expect(phones.door.state).toBe("closed");
  await vi.waitFor(() => expect(kept()).toEqual({ systems: [] }));
});

test("the door opens again with the connection, and stays closed for phones that never used it", async () => {
  const world = fixture({ count: 1 });
  await vi.waitFor(() => expect(world.phones.door.state).toBe("closed"));
  await world.phones.prepare();
  world.phones.done();
  expect(world.phones.door.state).toBe("open");
  world.become(offline);
  expect(world.phones.door.state).toBe("closed");
  world.become(connected);
  await vi.waitFor(() => expect(world.phones.door.state).toBe("open"));
  world.world.chosen = ids.debian;
  world.become(offline);
  world.become(connected);
  world.letIn(2);
  expect(world.phones.door.state).toBe("closed");
  expect(world.scripts).not.toContain("remove");
});

test("a removal that failed is tried again at the next connection", async () => {
  const world = fixture();
  world.answers.remove = { exitCode: 1 };
  await world.phones.prepare();
  world.phones.done();
  await vi.waitFor(() => expect(world.logs.join()).toMatch(/not removed/));
  expect(kept()).toEqual({ systems: [ids.ubuntu] });
  delete world.answers.remove;
  world.become(offline);
  world.become(connected);
  await vi.waitFor(() => expect(kept()).toEqual({ systems: [] }));
});

test("says what is in the way, and leaves the door closed", async () => {
  const world = fixture();
  const fails = async (text: RegExp) => {
    expect(message(await world.phones.prepare())).toMatch(text);
    expect(world.phones.door.state).toBe("closed");
  };
  world.answers["install sam"] = { exitCode: noSuchUser };
  await fails(/cannot sign in/);
  world.answers["install sam"] = { exitCode: portTaken };
  await fails(/port/);
  world.answers["install sam"] = { exitCode: 100, output: "E: no network" };
  await fails(/online/);
  expect(world.logs.join()).toContain("E: no network");
  world.answers.name = { exitCode: 0, output: "nothing" };
  await fails(/cannot reach Linux/);
  world.world.addresses = [];
  await fails(/no network/);
  world.world.older = true;
  await fails(/older/);
  world.become(offline);
  await fails(/not connected/);
});

test("says that another program has the port", async () => {
  const other = createServer().listen(0, "0.0.0.0");
  await once(other, "listening");
  closing.push(() => other.close());
  const { port } = other.address() as AddressInfo;
  const { phones } = fixture({ port });
  expect(message(await phones.prepare())).toContain(`port ${port}`);
  expect(phones.door.state).toBe("closed");
});

test("carries a connection both ways, and ends it when the door closes", async () => {
  const { phones, opened, become } = fixture();
  await phones.prepare();
  const dial = async (): Promise<Socket> => {
    const socket = connect(phones.door.port!, "127.0.0.1");
    socket.on("error", () => {});
    closing.push(() => socket.destroy());
    const before = opened.length;
    await once(socket, "connect");
    await vi.waitFor(() => expect(opened).toHaveLength(before + 1));
    return socket;
  };
  const first = await dial();
  opened[0]!.finish("ok");
  first.write("to Linux");
  const read = await new Promise<Uint8Array | null>((done) => opened[0]!.endpoint.read(100, done));
  expect(Buffer.from(read!).toString()).toBe("to Linux");
  opened[0]!.endpoint.write(Buffer.from("to the phone"), () => {});
  const [bytes] = (await once(first, "data")) as [Buffer];
  expect(bytes.toString()).toBe("to the phone");

  const second = await dial();
  const refused = once(second, "close");
  opened[1]!.finish("connect_failed");
  await refused;

  const ended = once(first, "close");
  become(offline);
  await ended;
});
