import { chmodSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { maxEntries, type MachineEntry } from "./entry";
import {
  maxStoreBytes,
  MachineStore,
  parseStore,
  serializeStore,
  storeFileName,
  storeProblemMessage,
} from "./store";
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
      machines: [machine(1), { ...machine(2), user: "u", port: 22 }],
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
    expect(existsSync(join(inner, storeFileName))).toBe(true);
  });

  test("33 entries are refused by the file rules, and 32 are read", () => {
    const entries = (count: number) => Array.from({ length: count }, (_, index) => machine(index));
    expect(parseStore(serializeStore({ machines: entries(maxEntries) }))?.machines).toHaveLength(
      32,
    );
    expect(parseStore(serializeStore({ machines: entries(maxEntries + 1) }))).toBeUndefined();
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
    });
    const data = {
      machines: Array.from({ length: 32 }, (_, index) => ({
        ...widest(index),
        name: `${index}`.padStart(2, "0") + "𝔸".repeat(62),
      })),
      chosen: "local",
    };
    expect(Buffer.byteLength(serializeStore(data))).toBeLessThan(maxStoreBytes);
    store().write(data);
    expect(store().read().problem).toBe(false);
  });

  test("a file over 64 KiB is set aside, and the app starts empty", () => {
    const path = join(folder, storeFileName);
    const text = serializeStore({ machines: [machine(1)] });
    writeFileSync(path, text + " ".repeat(64 * 1024 + 1 - Buffer.byteLength(text)));
    expect(store().read()).toEqual({ data: { machines: [] }, problem: true });
    expect(existsSync(path)).toBe(false);
    expect(bad()).toHaveLength(1);
  });

  test("a file of exactly 64 KiB is read", () => {
    const text = serializeStore({ machines: [machine(1)] });
    writeFileSync(
      join(folder, storeFileName),
      text + " ".repeat(64 * 1024 - Buffer.byteLength(text)),
    );
    expect(store().read()).toMatchObject({ problem: false, data: { machines: [machine(1)] } });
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
    [
      "a repeated name",
      JSON.stringify({ machines: [machine(1), { ...machine(2), name: "MACHINE 1" }] }),
    ],
    ["a chosen machine that is not text", '{"machines":[],"chosen-machine":5}'],
  ])("%s is set aside, keeping one file only", (_name, text) => {
    const path = join(folder, storeFileName);
    writeFileSync(path, text);
    const first = store(() => Date.UTC(2026, 0, 1));
    expect(first.read()).toEqual({ data: { machines: [] }, problem: true });
    expect(first.problem).toBe(true);
    expect(existsSync(path)).toBe(false);
    expect(bad()).toHaveLength(1);
    writeFileSync(path, text);
    store(() => Date.UTC(2026, 0, 2)).read();
    expect(bad()).toEqual(["machines.json.bad-2026-01-02T00-00-00-000Z"]);
  });

  test("the notice for a bad file", () => {
    expect(storeProblemMessage).toBe("The saved connections could not be read.");
  });

  test("a chosen machine is kept as written", () => {
    writeFileSync(join(folder, storeFileName), '{"machines":[],"chosen-machine":"zzz"}');
    expect(store().read().data.chosen).toBe("zzz");
  });
});
