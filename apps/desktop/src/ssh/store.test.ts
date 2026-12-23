import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { type MachineEntry } from "./entry";
import { maxStoreBytes, MachineStore, parseStore, serializeStore, storeFileName } from "./store";
import { temporaryFolder } from "./test-support";

let folder: string;
let remove: () => Promise<void>;
beforeEach(async () => {
  ({ path: folder, remove } = await temporaryFolder());
});
afterEach(() => remove());

const machine = (index: number): MachineEntry => ({
  id: index.toString(16).padStart(12, "0"),
  name: `machine ${index}`,
  host: `host${index}.example.test`,
  connectAtStart: true,
});

const store = (now = () => Date.UTC(2026, 11, 11, 12, 0, 0)) => new MachineStore(folder, now);
const bad = () => readdirSync(folder).filter((name) => name.startsWith("machines.json.bad-"));

describe("the machines file", () => {
  test("a missing file is no entries and no problem", () => {
    expect(store().read()).toEqual({ data: { machines: [] }, problem: false });
  });

  test("writes with mode 0600 through a temporary name, and reads back", () => {
    const data = {
      machines: [machine(1), { ...machine(2), user: "u", port: 22, identityFile: "~/key" }],
      chosen: "000000000001",
    };
    store().write(data);
    const path = join(folder, storeFileName);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(folder)).toEqual([storeFileName]);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      machines: data.machines,
      "chosen-machine": "000000000001",
    });
    expect(store().read()).toEqual({ data, problem: false });
  });

  test("a stale temporary file does not stop a write", () => {
    store().write({ machines: [machine(1)] });
    writeFileSync(join(folder, `${storeFileName}.tmp`), "stale", { mode: 0o444 });
    chmodSync(join(folder, `${storeFileName}.tmp`), 0o444);
    store().write({ machines: [machine(1), machine(2)] });
    expect(store().read().data.machines).toHaveLength(2);
  });

  test("a write makes the folder, mode 0700, when it is not there yet", () => {
    const inner = join(folder, "app", "storage");
    new MachineStore(inner).write({ machines: [] });
    expect(statSync(inner).mode & 0o777).toBe(0o700);
    expect(existsSync(join(inner, storeFileName))).toBe(true);
  });

  test("32 entries with every field at its limit fit in the file limit", () => {
    const widest = (index: number): MachineEntry => ({
      id: index.toString(16).padStart(12, "0"),
      name: "𝔸".repeat(64),
      host: "h".repeat(253),
      user: "u".repeat(32),
      port: 65535,
      identityFile: "/" + "k".repeat(1023),
      connectAtStart: false,
      serverId: "11111111-1111-4111-8111-111111111111",
    });
    const data = {
      machines: Array.from({ length: 32 }, (_, index) => ({
        ...widest(index),
        name: `${index}`.padStart(2, "0") + "𝔸".repeat(62),
      })),
      chosen: "local",
      localServerId: "11111111-1111-4111-8111-111111111111",
    };
    expect(Buffer.byteLength(serializeStore(data))).toBeLessThan(maxStoreBytes);
    store().write(data);
    expect(store().read().problem).toBe(false);
    expect(
      parseStore(serializeStore({ machines: [...data.machines, machine(32)] })),
    ).toBeUndefined();
  });

  test("entries with equal names are read", () => {
    const machines = [machine(1), { ...machine(2), name: machine(1).name }];
    writeFileSync(join(folder, storeFileName), serializeStore({ machines }));
    expect(store().read()).toMatchObject({ problem: false, data: { machines } });
  });

  test("an icon of an unknown name is left out, and the entry is kept", () => {
    const entry = { ...machine(1), icon: "toaster" };
    writeFileSync(join(folder, storeFileName), JSON.stringify({ machines: [entry] }));
    expect(store().read()).toEqual({ problem: false, data: { machines: [machine(1)] } });
  });

  test("the ids of the servers are kept, and one that is not valid is left out", () => {
    const serverId = "11111111-1111-4111-8111-111111111111";
    const data = { machines: [{ ...machine(1), serverId }], localServerId: serverId };
    store().write(data);
    expect(store().read()).toEqual({ data, problem: false });
    const entry = { ...machine(1), serverId: "local" };
    const text = JSON.stringify({ machines: [entry], "local-server": 7 });
    writeFileSync(join(folder, storeFileName), text);
    expect(store().read()).toEqual({ data: { machines: [machine(1)] }, problem: false });
  });

  test("keeps the computers that the hub last led to", () => {
    const ledTo = ["11111111-1111-4111-8111-111111111111"];
    store().write({ machines: [], ledTo });
    expect(store().read().data).toEqual({ machines: [], ledTo });
    writeFileSync(
      join(folder, storeFileName),
      JSON.stringify({ machines: [], "led-to": [7, ...ledTo] }),
    );
    expect(store().read().data).toEqual({ machines: [], ledTo });
  });

  test("keeps the pinned host keys of a connection and the servers that let the app in", () => {
    const joined: MachineEntry = {
      ...machine(1),
      user: "ada@home.example",
      hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }],
      ownKey: true,
    };
    const id = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";
    const known = [
      { id, letIn: true as const, hostKeys: [{ type: "ssh-ed25519", encoded: "AAAA" }] },
      { id: id.replace("1", "2"), at: { host: "kiln.example.test", port: 2222 } },
    ];
    store().write({ machines: [joined], known });
    expect(store().read()).toEqual({ data: { machines: [joined], known }, problem: false });
  });

  test("a file over 512 KiB is set aside, and the app starts empty", () => {
    const path = join(folder, storeFileName);
    const text = serializeStore({ machines: [machine(1)] });
    writeFileSync(path, text.padEnd(512 * 1024));
    expect(store().read()).toMatchObject({ problem: false, data: { machines: [machine(1)] } });
    writeFileSync(path, text + " ".repeat(512 * 1024 + 1 - Buffer.byteLength(text)));
    expect(store().read()).toEqual({ data: { machines: [] }, problem: true });
    expect(existsSync(path)).toBe(false);
    expect(bad()).toHaveLength(1);
  });

  test.each([
    ["not JSON", "{"],
    ["not an object", "[]"],
    ["no machines", "{}"],
    ["machines not an array", '{"machines":{}}'],
    ["an entry that is not an object", '{"machines":[3]}'],
    ["an entry with no id", '{"machines":[{"name":"a","host":"h","connectAtStart":true}]}'],
    ["a bad host", JSON.stringify({ machines: [{ ...machine(1), host: "-x" }] })],
    ["a repeated id", JSON.stringify({ machines: [machine(1), { ...machine(1), name: "other" }] })],
    ["a chosen machine that is not text", '{"machines":[],"chosen-machine":5}'],
  ])("%s is set aside, keeping one file only", (_name, text) => {
    const path = join(folder, storeFileName);
    writeFileSync(path, text);
    const first = store(() => Date.UTC(2026, 0, 1));
    expect(first.read()).toEqual({ data: { machines: [] }, problem: true });
    expect(existsSync(path)).toBe(false);
    expect(bad()).toHaveLength(1);
    writeFileSync(path, text);
    store(() => Date.UTC(2026, 0, 2)).read();
    expect(bad()).toEqual(["machines.json.bad-2026-01-02T00-00-00-000Z"]);
  });
});
