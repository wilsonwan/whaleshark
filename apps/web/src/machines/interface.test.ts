import { describe, expect, test, vi } from "vite-plus/test";
import { readDesktop } from "../desktop/desktop";
import { unreadableState } from "../desktop/server";
import { maxNoteLength, readMachines, unreadableResultText } from "./interface";

const socket = "ssh://forge";
const id = "0123456789ab";

const localSummary = {
  id: "local",
  name: "This computer",
  kind: "local",
  active: true,
  state: { state: "connecting", socket: "~/.whaleshark/server.sock", machine: "local" },
};

const sshSummary = {
  id,
  name: "Forge",
  kind: "ssh",
  active: true,
  state: { state: "not-installed", reason: "missing", socket, machine: id },
  host: "forge.example",
  user: "ada",
  port: 2222,
  identityFile: "~/.ssh/forge",
  connectAtStart: false,
};

function rawMachines() {
  let changeListener: (value: unknown) => void = () => {};
  const unsubscribe = vi.fn();
  const raw = {
    list: vi.fn(async (): Promise<unknown> => [localSummary, sshSummary]),
    onChange: vi.fn((listener: (value: unknown) => void) => {
      changeListener = listener;
      return unsubscribe;
    }),
    save: vi.fn(async (_entry: unknown): Promise<unknown> => ({ ok: true, id })),
    remove: vi.fn(async (_id: unknown): Promise<unknown> => ({ ok: true, id })),
    connect: vi.fn(),
    disconnect: vi.fn(),
    retry: vi.fn(),
    choose: vi.fn(),
    chosen: vi.fn(async (): Promise<unknown> => id),
    describe: vi.fn(async (_id: unknown): Promise<unknown> => ({
      user: "ada",
      hostname: "forge.example",
      port: 2222,
    })),
    reached: vi.fn(async (_id: unknown): Promise<unknown> => undefined),
    storeProblem: vi.fn(async (): Promise<unknown> => null),
  };
  return { raw, push: (value: unknown) => changeListener(value), unsubscribe };
}

describe("reading the machines part", () => {
  test("is missing in a plain browser, and when it is not an object", () => {
    expect(readDesktop({}).machines).toBeUndefined();
    expect(readDesktop({ machines: "machines" }).machines).toBeUndefined();
    expect(readMachines(null)).toBeUndefined();
  });

  test.each([
    "list",
    "onChange",
    "save",
    "remove",
    "connect",
    "disconnect",
    "retry",
    "choose",
    "chosen",
    "describe",
    "reached",
    "storeProblem",
  ])("is missing whole when %s is not a function", (name) => {
    const { raw } = rawMachines();
    expect(readDesktop({ machines: { ...raw, [name]: 42 } }).machines).toBeUndefined();
    expect(readDesktop({ machines: raw }).machines).toBeDefined();
  });

  test("is missing when reading it throws, and is read beside the other parts", () => {
    const throwing = {
      get machines() {
        throw new Error("blocked");
      },
    };
    expect(readDesktop(throwing)).toEqual({});
    const { raw } = rawMachines();
    expect(readDesktop({ machines: raw, window: "broken" }).machines).toBeDefined();
  });
});

describe("the list", () => {
  test("holds this computer and the saved connections, with their fields", async () => {
    const { raw } = rawMachines();
    expect(await readMachines(raw)!.list()).toEqual([localSummary, sshSummary]);
  });

  test("keeps the destination version separate from the current route", async () => {
    const { raw } = rawMachines();
    const reconnected = { ...sshSummary, route: 4, destinationVersion: 3 };
    raw.list.mockResolvedValueOnce([reconnected]);
    expect(await readMachines(raw)!.list()).toEqual([reconnected]);
  });

  test("leaves out the optional fields that are not set", async () => {
    const { raw } = rawMachines();
    const bare = {
      id,
      name: "Forge",
      kind: "ssh",
      active: false,
      host: "forge",
      state: sshSummary.state,
    };
    raw.list.mockResolvedValueOnce([bare]);
    expect(await readMachines(raw)!.list()).toEqual([bare]);
  });

  test("drops a malformed summary, and keeps the rest", async () => {
    const { raw } = rawMachines();
    const { host: _host, ...noHost } = sshSummary;
    raw.list.mockResolvedValueOnce([
      null,
      "machine",
      { ...localSummary, id: "" },
      { ...localSummary, id: 7 },
      { ...localSummary, name: 7 },
      { ...localSummary, kind: "tailscale" },
      { ...localSummary, active: "yes" },
      noHost,
      { ...sshSummary, host: 7 },
      sshSummary,
    ]);
    expect(await readMachines(raw)!.list()).toEqual([sshSummary]);
  });

  test("keeps the first of two summaries with one id", async () => {
    const { raw } = rawMachines();
    raw.list.mockResolvedValueOnce([localSummary, { ...localSummary, name: "Other" }]);
    expect(await readMachines(raw)!.list()).toEqual([localSummary]);
  });

  test("leaves out an optional field of the wrong type", async () => {
    const { raw } = rawMachines();
    raw.list.mockResolvedValueOnce([
      { ...sshSummary, user: 7, port: 0, identityFile: [], connectAtStart: "yes" },
    ]);
    const [summary] = await readMachines(raw)!.list();
    expect(summary).toEqual({
      id,
      name: "Forge",
      kind: "ssh",
      active: true,
      state: sshSummary.state,
      host: "forge.example",
    });
  });

  test.each([65536, 1.5, -1, "22"])("leaves out the port %s", async (port) => {
    const { raw } = rawMachines();
    raw.list.mockResolvedValueOnce([{ ...sshSummary, port }]);
    const [summary] = await readMachines(raw)!.list();
    expect(summary).not.toHaveProperty("port");
  });

  test("reads the ways to a computer, and drops what is not one", async () => {
    const { raw } = rawMachines();
    const ways = [
      { kind: "named", name: "forge" },
      { kind: "local", address: "192.168.1.5", port: 22, inUse: true },
    ];
    raw.list.mockResolvedValueOnce([
      { ...sshSummary, ways: [...ways, null, { kind: "relay", address: "1.2.3.4" }] },
      { ...sshSummary, id: "ba9876543210", ways: "home" },
    ]);
    const [first, second] = await readMachines(raw)!.list();
    expect(first!.ways).toEqual(ways);
    expect(second).not.toHaveProperty("ways");
  });

  test("reads where an update stands, and drops one that it does not know", async () => {
    const { raw } = rawMachines();
    const readUpdate = async (update: unknown) => {
      raw.list.mockResolvedValueOnce([{ ...localSummary, update }]);
      return (await readMachines(raw)!.list())[0]!;
    };
    const stages = [
      { state: "older", asks: true },
      { state: "waiting", busy: true, keepOpen: false },
      { state: "waiting", busy: true, keepOpen: false, automatic: true, updateId: "aaaaaaaaaaaa" },
      { state: "updating", keepOpen: true },
      { state: "updating", keepOpen: true, phase: "preparing" },
      { state: "updating", keepOpen: false, phase: "restarting" },
      { state: "waiting", keepOpen: false, busy: false, automatic: true },
      { state: "failed", problem: "No space.", asks: false },
    ];
    for (const update of stages)
      expect((await readUpdate({ ...update, extra: 1 })).update).toEqual(update);
    for (const update of [
      null,
      "older",
      { state: "older" },
      { state: "waiting", busy: 1, keepOpen: false },
      { state: "updating" },
      { state: "failed", asks: false },
      { state: "paused" },
    ])
      expect(await readUpdate(update)).not.toHaveProperty("update");
  });

  test("reads a malformed state as unreadable, on the machine it belongs to", async () => {
    const { raw } = rawMachines();
    raw.list.mockResolvedValueOnce([{ ...sshSummary, state: { state: "listening", socket } }]);
    const [summary] = await readMachines(raw)!.list();
    expect(summary!.state).toEqual({ ...unreadableState, machine: id });
  });

  test("is empty when the answer is not a list, or the call fails", async () => {
    const { raw } = rawMachines();
    raw.list.mockResolvedValueOnce({ machines: [] });
    expect(await readMachines(raw)!.list()).toEqual([]);
    raw.list.mockRejectedValueOnce(new Error("bridge"));
    expect(await readMachines(raw)!.list()).toEqual([]);
  });
});

describe("changes", () => {
  test("are read like the list, and can be stopped", () => {
    const { raw, push, unsubscribe } = rawMachines();
    const machines = readMachines(raw)!;
    const lists: unknown[] = [];
    const stop = machines.onChange((list) => lists.push(list));
    push([localSummary, { ...sshSummary, name: 7 }]);
    push("nothing");
    expect(lists).toEqual([[localSummary], []]);
    stop();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  test("have no listener when the part cannot subscribe", () => {
    const { raw } = rawMachines();
    raw.onChange.mockImplementationOnce(() => {
      throw new Error("bridge");
    });
    expect(() => readMachines(raw)!.onChange(() => {})()).not.toThrow();
  });
});

describe("saving and removing", () => {
  test("pass the entry on and read a good result", async () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    const entry = { host: "forge", connectAtStart: true };
    expect(await machines.save(entry)).toEqual({ ok: true, id });
    expect(raw.save).toHaveBeenCalledWith(entry);
    expect(await machines.remove(id)).toEqual({ ok: true, id });
    expect(raw.remove).toHaveBeenCalledWith(id);
  });

  test("read a refusal with the field it names", async () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    raw.save.mockResolvedValueOnce({ ok: false, field: "host", message: "Enter a host." });
    expect(await machines.save({ host: "", connectAtStart: true })).toEqual({
      ok: false,
      field: "host",
      message: "Enter a host.",
    });
    raw.save.mockResolvedValueOnce({ ok: false, message: "At most 32 connections can be saved." });
    expect(await machines.save({ host: "a", connectAtStart: true })).toEqual({
      ok: false,
      message: "At most 32 connections can be saved.",
    });
    raw.save.mockResolvedValueOnce({ ok: false, field: "colour", message: "No." });
    expect(await machines.save({ host: "a", connectAtStart: true })).toEqual({
      ok: false,
      message: "No.",
    });
  });

  test.each([
    undefined,
    "ok",
    { ok: true },
    { ok: true, id: "" },
    { ok: false },
    { ok: false, message: 3 },
    { ok: "maybe", message: "m" },
  ])("read %j as an answer that cannot be read", async (answer) => {
    const { raw } = rawMachines();
    raw.save.mockResolvedValueOnce(answer);
    raw.remove.mockResolvedValueOnce(answer);
    const machines = readMachines(raw)!;
    const failed = { ok: false, message: unreadableResultText };
    expect(await machines.save({ host: "a", connectAtStart: true })).toEqual(failed);
    expect(await machines.remove(id)).toEqual(failed);
  });

  test("read a failed call as an answer that cannot be read", async () => {
    const { raw } = rawMachines();
    raw.save.mockRejectedValueOnce(new Error("bridge"));
    raw.remove.mockRejectedValueOnce(new Error("bridge"));
    const machines = readMachines(raw)!;
    const failed = { ok: false, message: unreadableResultText };
    expect(await machines.save({ host: "a", connectAtStart: true })).toEqual(failed);
    expect(await machines.remove(id)).toEqual(failed);
  });
});

describe("the actions", () => {
  test("connect, disconnect, retry and choose pass the id on", () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    machines.connect(id);
    machines.disconnect(id);
    machines.retry(id);
    machines.choose("local");
    expect(raw.connect).toHaveBeenCalledWith(id);
    expect(raw.disconnect).toHaveBeenCalledWith(id);
    expect(raw.retry).toHaveBeenCalledWith(id);
    expect(raw.choose).toHaveBeenCalledWith("local");
  });

  test("the chosen machine is text, and All when the answer is not", async () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    expect(await machines.chosen()).toBe(id);
    raw.chosen.mockResolvedValueOnce(7);
    expect(await machines.chosen()).toBeNull();
    raw.chosen.mockRejectedValueOnce(new Error("bridge"));
    expect(await machines.chosen()).toBeNull();
  });

  test("the view of a connection is read, or an error", async () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    expect(await machines.describe(id)).toEqual({
      user: "ada",
      hostname: "forge.example",
      port: 2222,
    });
    expect(raw.describe).toHaveBeenCalledWith(id);
    raw.describe.mockResolvedValueOnce({ error: "ssh -G failed" });
    expect(await machines.describe(id)).toEqual({ error: "ssh -G failed" });
    for (const answer of [
      undefined,
      { user: "ada", hostname: "forge", port: 0 },
      { user: 1, hostname: "forge", port: 22 },
    ]) {
      raw.describe.mockResolvedValueOnce(answer);
      expect(await machines.describe(id)).toEqual({ error: unreadableResultText });
    }
    raw.describe.mockRejectedValueOnce(new Error("bridge"));
    expect(await machines.describe(id)).toEqual({ error: unreadableResultText });
  });

  test("where a machine is reached is passed on only when it can be read", async () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    const at = {
      host: "forge.example",
      port: 2222,
      keys: [{ type: "ssh-ed25519", encoded: "AA" }],
    };
    raw.reached.mockResolvedValueOnce(at);
    expect(await machines.reached(id)).toEqual(at);
    expect(raw.reached).toHaveBeenCalledWith(id);
    for (const answer of [undefined, null, { ...at, port: 0 }, { host: "x" }, "x"]) {
      raw.reached.mockResolvedValueOnce(answer);
      expect(await machines.reached(id)).toBeUndefined();
    }
    raw.reached.mockRejectedValueOnce(new Error("bridge"));
    expect(await machines.reached(id)).toBeUndefined();
  });

  test("the command that lets this computer in is a text, null without a key, and unknown otherwise", async () => {
    const { raw } = rawMachines();
    expect(readMachines(raw)!.keyCommand).toBeUndefined();
    const keyCommand = vi.fn(async (_id: unknown): Promise<unknown> => undefined);
    const machines = readMachines({ ...raw, keyCommand })!;
    for (const [reply, read] of [
      [{ command: "let in" }, "let in"],
      [{ command: null }, null],
      [{ command: 1 }, undefined],
      [{ command: "a\u0007" }, undefined],
      [undefined, undefined],
    ]) {
      keyCommand.mockResolvedValueOnce(reply);
      expect(await machines.keyCommand!(id)).toBe(read);
    }
    keyCommand.mockRejectedValueOnce(new Error("bridge"));
    expect(await machines.keyCommand!(id)).toBeUndefined();
  });

  test("the trusted way keeps what another computer can use, and is absent from older apps", async () => {
    const { raw } = rawMachines();
    expect(readMachines(raw)!.trustedWay).toBeUndefined();
    const trustedWay = vi.fn(async (_id: unknown): Promise<unknown> => undefined);
    const machines = readMachines({ ...raw, trustedWay })!;
    const address = { address: "192.0.2.7", port: 22 };
    const key = (index: number) => ({ type: "ssh-ed25519", encoded: `KEY${index}` });
    const keys = Array.from({ length: 9 }, (_, index) => key(index));
    trustedWay.mockResolvedValueOnce({
      addresses: [{ address: "fe80::1%eth0", port: 22 }, address],
      hostKeys: [{ type: "ssh ed", encoded: "x" }, ...keys],
    });
    expect(await machines.trustedWay!(id)).toEqual({
      addresses: [address],
      hostKeys: keys.slice(0, 8),
    });
    expect(trustedWay).toHaveBeenCalledWith(id);
    expect(await machines.trustedWay!(id)).toBeUndefined();
    trustedWay.mockRejectedValueOnce(new Error("bridge"));
    expect(await machines.trustedWay!(id)).toBeUndefined();
  });

  test("hands the way through the hub on, and is absent from older apps", () => {
    const { raw } = rawMachines();
    expect(readMachines(raw)!.setHubWay).toBeUndefined();
    const setHubWay = vi.fn();
    const machines = readMachines({ ...raw, setHubWay })!;
    machines.setHubWay!({ hub: id, computers: [] });
    machines.setHubWay!(null);
    expect(setHubWay.mock.calls).toEqual([[{ hub: id, computers: [] }], [null]]);
  });

  test("the error of a view is cut to the limit", async () => {
    const { raw } = rawMachines();
    raw.describe.mockResolvedValueOnce({ error: "é".repeat(maxNoteLength + 5) });
    expect(await readMachines(raw)!.describe(id)).toEqual({ error: "é".repeat(maxNoteLength) });
  });

  test("the store problem is text or null, and cut to the limit", async () => {
    const { raw } = rawMachines();
    const machines = readMachines(raw)!;
    expect(await machines.storeProblem()).toBeNull();
    raw.storeProblem.mockResolvedValueOnce("The saved connections could not be read.");
    expect(await machines.storeProblem()).toBe("The saved connections could not be read.");
    raw.storeProblem.mockResolvedValueOnce("é".repeat(maxNoteLength + 5));
    expect(await machines.storeProblem()).toBe("é".repeat(maxNoteLength));
    raw.storeProblem.mockResolvedValueOnce(7);
    expect(await machines.storeProblem()).toBeNull();
    raw.storeProblem.mockResolvedValueOnce("");
    expect(await machines.storeProblem()).toBeNull();
    raw.storeProblem.mockRejectedValueOnce(new Error("bridge"));
    expect(await machines.storeProblem()).toBeNull();
  });
});

test("rejects invalid machine ids, mismatched kinds and names outside the saved limits", async () => {
  const { raw } = rawMachines();
  raw.list.mockResolvedValueOnce([
    { ...sshSummary, id: "ABCDEF123456" },
    { ...sshSummary, id: "a".repeat(13) },
    { ...sshSummary, id: "local" },
    { ...localSummary, id },
    { ...sshSummary, name: "line\nbreak" },
    { ...sshSummary, name: "a".repeat(65) },
    { ...sshSummary, name: "" },
    { ...sshSummary, selection: -1, state: localSummary.state },
    localSummary,
  ]);
  const machines = readMachines(raw)!;
  expect(await machines.list()).toEqual([
    { ...sshSummary, state: { ...unreadableState, machine: id } },
    localSummary,
  ]);
  raw.chosen.mockResolvedValueOnce("invalid");
  expect(await machines.chosen()).toBeNull();
  raw.remove.mockResolvedValueOnce({ ok: true, id: "invalid" });
  expect(await machines.remove(id)).toEqual({ ok: false, message: unreadableResultText });
});

test("a server's id is read when it is one, and left out otherwise", async () => {
  const { raw } = rawMachines();
  const serverId = "11111111-1111-4111-8111-111111111111";
  raw.list.mockResolvedValueOnce([
    { ...localSummary, serverId },
    { ...sshSummary, serverId: "local" },
  ]);
  expect(await readMachines(raw)!.list()).toEqual([{ ...localSummary, serverId }, sshSummary]);
});

test("equal names get their address, in the list and in a pushed change", async () => {
  const { raw, push } = rawMachines();
  const equal = [{ ...localSummary, name: "Forge" }, sshSummary];
  const expected = ["Forge (this computer)", "Forge (ada@forge.example:2222)"];
  raw.list.mockResolvedValueOnce(equal);
  const machines = readMachines(raw)!;
  expect((await machines.list()).map((machine) => machine.name)).toEqual(expected);
  const heard = vi.fn();
  machines.onChange(heard);
  push(equal);
  expect(heard.mock.lastCall![0].map((machine: { name: string }) => machine.name)).toEqual(
    expected,
  );
});

describe("joining a computer of the list", () => {
  const listed = {
    id: "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10",
    name: "Kiln",
    user: "ada",
    addresses: [{ address: "192.0.2.7", port: 22 }],
    hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }],
  };

  test("is absent from an older app", () => {
    const machines = readMachines(rawMachines().raw)!;
    expect(machines.join).toBeUndefined();
    expect(machines.device).toBeUndefined();
  });

  test("passes the same attempt to join and cancel", async () => {
    const join = vi.fn(async () => ({ state: "no-access" }));
    const cancelJoin = vi.fn();
    const machines = readMachines({ ...rawMachines().raw, join, cancelJoin, device: vi.fn() })!;
    const pending = machines.join!(listed, "try", "one");
    machines.cancelJoin!(listed.id, "one");
    await pending;
    expect(join).toHaveBeenCalledExactlyOnceWith(listed, "try", "one");
    expect(cancelJoin).toHaveBeenCalledExactlyOnceWith(listed.id, "one");
  });

  test("passes on each answer it can read", async () => {
    const join = vi.fn(async (..._: unknown[]): Promise<unknown> => undefined);
    const machines = readMachines({ ...rawMachines().raw, join, device: vi.fn() })!;
    for (const answer of [
      { state: "joined", id },
      { state: "no-access" },
      { state: "other-key" },
      { state: "unreachable", message: "No answer." },
    ]) {
      join.mockResolvedValueOnce(answer);
      expect(await machines.join!(listed, "try")).toEqual(answer);
    }
    expect(join).toHaveBeenLastCalledWith(listed, "try");
    for (const answer of [undefined, { state: "joined", id: "../x" }, { state: "open" }]) {
      join.mockResolvedValueOnce(answer);
      expect(await machines.join!(listed, "try")).toMatchObject({ state: "failed" });
    }
  });

  test("reads the name and the key of this app", async () => {
    const key = Buffer.alloc(32, 7).toString("base64");
    const device = vi.fn(async (): Promise<unknown> => ({ name: "Bellows", key }));
    const machines = readMachines({ ...rawMachines().raw, device, join: vi.fn() })!;
    expect(await machines.device!()).toEqual({ name: "Bellows", key });
    device.mockResolvedValueOnce({ name: "Bellows", key: "short" });
    expect(await machines.device!()).toBeUndefined();
  });
});
