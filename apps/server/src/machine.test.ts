import { describe, expect, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import {
  Machine,
  machineName,
  readMachineName,
  systemHostName,
  type NameSources,
} from "./machine.ts";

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
    expect(machineName(`${"c".repeat(254)} d`)).toBe("c".repeat(254));
    expect(machineName(`${"c".repeat(250)}${" ".repeat(10)}d`)).toBe("c".repeat(250));
    expect(machineName(`${"🐋".repeat(254)}\u3000🐋`)).toBe("🐋".repeat(254));
  });

  const named = (change: Partial<NameSources>) =>
    readMachineName({
      platform: "linux",
      hostName: () => "box.example.net",
      computerName: () => "Ada's laptop\n",
      machineInfo: () => {
        throw new Error("ENOENT");
      },
      ...change,
    });
  const info = (text: string) => named({ machineInfo: () => text });

  test("is the host name without its domain when the person gave none", () => {
    expect(named({})).toBe("box");
    expect(named({ hostName: () => "box" })).toBe("box");
    expect(named({ hostName: () => "192.168.1.20" })).toBe("192.168.1.20");
    expect(named({ hostName: () => "" })).toBe("");
    expect(info("CHASSIS=desktop\n")).toBe("box");
    expect(info('PRETTY_HOSTNAME=""\n')).toBe("box");
  });

  test("is the pretty host name on Linux when one is set", () => {
    expect(info('CHASSIS=desktop\nPRETTY_HOSTNAME="Ada\'s \\"big\\" box"\n')).toBe(
      'Ada\'s "big" box',
    );
    expect(info("PRETTY_HOSTNAME='Work box'")).toBe("Work box");
    expect(info("PRETTY_HOSTNAME=Workbox\n")).toBe("Workbox");
  });

  test("is the computer name on macOS, and the host name when it cannot be read", () => {
    const platform = "darwin";
    expect(named({ platform })).toBe("Ada's laptop");
    const computerName = () => {
      throw new Error("no scutil");
    };
    expect(named({ platform, computerName })).toBe("box");
    expect(named({ platform: "win32" })).toBe("box");
  });

  test("production reads the machine's own name, at least once a minute", () => {
    expect(systemHostName.read("/ignored")).toBe(readMachineName());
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
      data: { name: "workstation", hostName: "workstation", icon: "" },
    });
    expect(machine.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(setup("x").machine.id).not.toBe(machine.id);
    expect(logs).toEqual([]);
  });

  test("starting with a count of archived sessions puts it in the first change, and a changed name keeps it", () => {
    const { directory, machine, held, setHostName } = setup("workstation");
    machine.start(3);
    expect(directory.seq).toBe(1);
    expect(held()?.data).toEqual({
      name: "workstation",
      hostName: "workstation",
      icon: "",
      archivedSessions: 3,
    });
    setHostName("laptop");
    machine.check();
    expect(held()?.data).toEqual({
      name: "laptop",
      hostName: "laptop",
      icon: "",
      archivedSessions: 3,
    });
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
    expect(logs).toEqual([
      `The machine's host name changed from "workstation" to "workstation.lan"`,
    ]);
  });

  test("a display name shows in place of the host name, which stays beside it", () => {
    const { directory, machine, held, logs } = setup("workstation");
    machine.start(3);
    machine.setDisplay({ name: "Studio" });
    expect(machine.name).toBe("Studio");
    expect(held()).toMatchObject({
      seq: 2,
      data: { name: "Studio", hostName: "workstation", icon: "", archivedSessions: 3 },
    });
    machine.setDisplay({ name: "Studio" });
    expect(directory.seq).toBe(2);
    machine.setDisplay({ name: "" });
    expect(held()).toMatchObject({
      seq: 3,
      data: { name: "workstation", hostName: "workstation", icon: "" },
    });
    expect(logs).toEqual([]);
  });

  test("a chosen icon stands beside the detected one, and is put with the name at once", () => {
    const directory = new Directory();
    const machine = new Machine({
      directory,
      log: () => {},
      readHostName: () => "box",
      detectIcon: () => "desktop",
    });
    machine.start();
    const data = () => directory.get("machine", machine.id)?.data;
    expect(data()).toEqual({ name: "box", hostName: "box", icon: "", detectedIcon: "desktop" });
    machine.setDisplay({ name: "Studio", icon: "laptop" });
    expect(directory.seq).toBe(2);
    machine.setDisplay({ name: "Desk" });
    expect(data()).toMatchObject({ name: "Desk", icon: "laptop", detectedIcon: "desktop" });
    machine.setDisplay({ icon: "" });
    expect(data()).toMatchObject({ name: "Desk", icon: "" });
  });

  test("a detection that fails leaves the detected icon out", () => {
    const directory = new Directory();
    const machine = new Machine({
      directory,
      log: () => {},
      readHostName: () => "box",
      detectIcon: () => {
        throw new Error("no");
      },
    });
    machine.start();
    expect(directory.get("machine", machine.id)?.data).toEqual({
      name: "box",
      hostName: "box",
      icon: "",
    });
  });

  test("a check with a display name set changes only the host name", () => {
    const { machine, held, setHostName } = setup("workstation");
    machine.start();
    machine.setDisplay({ name: "Studio" });
    expect(machine.check()).toBe(false);
    setHostName("laptop");
    expect(machine.check()).toBe(true);
    expect(held()?.data).toEqual({ name: "Studio", hostName: "laptop", icon: "" });
    machine.setArchivedSessions(1);
    expect(held()?.data).toEqual({
      name: "Studio",
      hostName: "laptop",
      icon: "",
      archivedSessions: 1,
    });
    machine.setDisplay({ name: "" });
    expect(held()?.data.name).toBe("laptop");
  });

  test("an unchanged name gives no change", () => {
    const { directory, machine, logs, setHostName } = setup("workstation");
    machine.start();
    expect(machine.check()).toBe(false);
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
    setHostName(`${"x".repeat(255)}${"y".repeat(45)}`);
    expect(machine.check()).toBe(false);
  });

  test("a log line escapes a name's characters outside printable ASCII", () => {
    const { machine, logs, setHostName } = setup("a");
    machine.start();
    setHostName("b\u001b[2Jforged");
    machine.check();
    expect(logs).toEqual([`The machine's host name changed from "a" to "b\\u001b[2Jforged"`]);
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

  test("watching reads the name again at each interval", () => {
    const { directory, machine, setHostName } = setup("one");
    machine.start();
    vi.useFakeTimers();
    try {
      const stop = machine.watch(5);
      setHostName("two");
      vi.advanceTimersByTime(5);
      stop();
      expect(directory.get("machine", machine.id)?.data.name).toBe("two");
      setHostName("three");
      vi.advanceTimersByTime(50);
      expect(directory.get("machine", machine.id)?.data.name).toBe("two");
    } finally {
      vi.useRealTimers();
    }
  });
});
