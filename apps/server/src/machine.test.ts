import { describe, expect, test } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { Machine, machineName, systemHostName } from "./machine.ts";
import { hostname } from "node:os";

/** A machine on a host name source the test controls. */
function setup(first: string | Error) {
  let current: string | Error = first;
  const directory = new Directory();
  const logs: string[] = [];
  const machine = new Machine({
    directory,
    log: (line) => logs.push(line),
    readHostName: () => {
      if (current instanceof Error) throw current;
      return current;
    },
  });
  return {
    directory,
    machine,
    logs,
    setHostName: (name: string | Error) => (current = name),
    held: () => directory.get("machine", machine.id),
  };
}

describe("the machine's name", () => {
  test("is trimmed, unknown when empty, and cut to 255 characters", () => {
    expect(machineName("workstation")).toBe("workstation");
    expect(machineName("  workstation\n")).toBe("workstation");
    expect(machineName("\t box.lan \r\n")).toBe("box.lan");
    expect(machineName("")).toBe("unknown");
    expect(machineName(" \n\t ")).toBe("unknown");
    expect(machineName("a".repeat(300))).toBe("a".repeat(255));
    expect(machineName("🐋".repeat(300))).toBe("🐋".repeat(255));
    expect(machineName(` ${"b".repeat(255)} `)).toBe("b".repeat(255));
    // A cut that ends in white space is trimmed again.
    expect(machineName(`${"c".repeat(254)} d`)).toBe("c".repeat(254));
    expect(machineName(`${"c".repeat(250)}${" ".repeat(10)}d`)).toBe("c".repeat(250));
    expect(machineName(`${"🐋".repeat(254)}\u3000🐋`)).toBe("🐋".repeat(254));
  });

  test("production reads the operating system's host name, at least once a minute", () => {
    expect(systemHostName.read("/ignored")).toBe(hostname());
    expect(systemHostName.checkIntervalMs).toBeGreaterThan(0);
    expect(systemHostName.checkIntervalMs).toBeLessThanOrEqual(60_000);
  });
});

describe("the machine entity", () => {
  test("starting puts the machine as the first change, with a random id", () => {
    const { directory, machine, held, logs } = setup("workstation");
    machine.start();
    expect(directory.seq).toBe(1);
    expect(held()).toEqual({
      kind: "machine",
      id: machine.id,
      seq: 1,
      data: { name: "workstation" },
    });
    expect(machine.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(setup("x").machine.id).not.toBe(machine.id);
    expect(logs).toEqual([]);
  });

  test("starting with a count of archived sessions puts it in the first change, and a changed name keeps it", () => {
    const { directory, machine, held, setHostName } = setup("workstation");
    machine.start(3);
    expect(directory.seq).toBe(1);
    expect(held()?.data).toEqual({ name: "workstation", archivedSessions: 3 });
    setHostName("laptop");
    machine.check();
    expect(held()?.data).toEqual({ name: "laptop", archivedSessions: 3 });
  });

  test("a changed name gives one change with a new seq, and one log line", () => {
    const { directory, machine, held, logs, setHostName } = setup("workstation");
    machine.start();
    const changes: number[] = [];
    directory.subscribe(undefined, (change) => changes.push(change.seq));
    setHostName("workstation.lan");
    expect(machine.check()).toBe(true);
    expect(held()).toMatchObject({ seq: 2, data: { name: "workstation.lan" } });
    expect(changes).toEqual([2]);
    expect(logs).toEqual([`The machine's name changed from "workstation" to "workstation.lan"`]);
  });

  test("an unchanged name gives no change", () => {
    const { directory, machine, logs, setHostName } = setup("workstation");
    machine.start();
    expect(machine.check()).toBe(false);
    // The same name with white space around it is the same name.
    setHostName(" workstation\n");
    expect(machine.check()).toBe(false);
    expect(directory.seq).toBe(1);
    expect(logs).toEqual([]);
  });

  test("white space, an empty name and a 300-character name are handled", () => {
    const { machine, held, setHostName } = setup("  padded  ");
    machine.start();
    expect(held()?.data.name).toBe("padded");
    setHostName("");
    machine.check();
    expect(held()).toMatchObject({ seq: 2, data: { name: "unknown" } });
    setHostName("x".repeat(300));
    machine.check();
    expect(held()).toMatchObject({ seq: 3, data: { name: "x".repeat(255) } });
    // Another 300-character name with the same first 255 characters is no change.
    setHostName(`${"x".repeat(255)}${"y".repeat(45)}`);
    expect(machine.check()).toBe(false);
  });

  test("a log line escapes a name's characters outside printable ASCII", () => {
    const { machine, logs, setHostName } = setup("a");
    machine.start();
    setHostName("b\u001b[2Jforged");
    machine.check();
    expect(logs).toEqual([`The machine's name changed from "a" to "b\\u001b[2Jforged"`]);
  });

  test("a host name that cannot be read is unknown at start, and changes nothing later", () => {
    const failing = setup(new Error("no name"));
    failing.machine.start();
    expect(failing.held()?.data.name).toBe("unknown");
    failing.setHostName("box");
    expect(failing.machine.check()).toBe(true);
    expect(failing.held()?.data.name).toBe("box");

    const { machine, directory, setHostName } = setup("box");
    machine.start();
    setHostName(new Error("no name"));
    expect(machine.check()).toBe(false);
    expect(directory.seq).toBe(1);
  });

  test("watching reads the name again at each interval", async () => {
    const { directory, machine, setHostName } = setup("one");
    machine.start();
    const stop = machine.watch(5);
    setHostName("two");
    await new Promise((resolve) => setTimeout(resolve, 100));
    stop();
    expect(directory.get("machine", machine.id)?.data.name).toBe("two");
    setHostName("three");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(directory.get("machine", machine.id)?.data.name).toBe("two");
  });
});
