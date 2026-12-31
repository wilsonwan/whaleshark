import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { listenWindows } from "../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../packages/local-server/src/test-system.ts";
import { checkServer } from "./check.ts";
import { setUpFakeService, uid, type FakeService } from "./bundle/test-bundle.ts";
import {
  serverStatus,
  install,
  status,
  uninstall,
  unitPath,
  type ServiceContext,
} from "./service.ts";
import { fakeServer, listenFakeServer, temporaryFolder } from "./test-support.ts";
import { unitText } from "./unit.ts";

let root: string;
let removeRoot: () => Promise<void>;
let fake: FakeService;
let out: string[];
let err: string[];
let context: ServiceContext;

function answer(...args: Parameters<FakeService["answer"]>) {
  fake.answer(...args);
}

function takeCalls(): string[] {
  return fake.takeCalls();
}

function runtimeDirs(): string[] {
  return fake.runtimeDirs();
}

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  fake = setUpFakeService(root);
  ({ context, out, err } = fake);
  answer("loginctl", "show-user", 0, "no");
});

afterEach(async () => {
  await removeRoot();
});

const unit = "whaleshark-server.service";

describe("install", () => {
  test("writes the unit, reloads, enables, starts and turns on lingering", () => {
    expect(install(context)).toBe(0);
    const path = join(root, "config", "systemd", "user", unit);
    expect(readFileSync(path, "utf8")).toBe(unitText(context));
    expect(statSync(path).mode & 0o777).toBe(0o644);
    expect(takeCalls()).toEqual([
      "systemctl --user show --property=Version",
      "systemctl --user daemon-reload",
      `systemctl --user enable ${unit}`,
      `systemctl --user start ${unit}`,
      `loginctl --no-ask-password show-user ${uid} --property=Linger --value`,
      "loginctl --no-ask-password enable-linger",
      `loginctl --no-ask-password show-user ${uid} --property=Linger --value`,
      `systemctl --user is-active ${unit}`,
    ]);
    expect(out).toContain(`Wrote the unit to ${path}`);
    expect(out).toContain("Log: journalctl --user -u whaleshark-server");
  });

  test("reports running and starting with the machine when they are so", () => {
    answer("systemctl", "is-active", 0, "active");
    answer("loginctl", "show-user", 0, "yes");
    expect(install(context)).toBe(0);
    expect(out).toContain("Running: yes");
    expect(out).toContain("Starts with this computer: yes");
    expect(takeCalls()).not.toContain("loginctl --no-ask-password enable-linger");
    expect(err).toEqual([]);
  });

  test("writes to ~/.config/systemd/user when XDG_CONFIG_HOME is not set", () => {
    delete context.env.XDG_CONFIG_HOME;
    expect(install(context)).toBe(0);
    expect(existsSync(join(root, "home", ".config", "systemd", "user", unit))).toBe(true);
  });

  test("a second install with the same unit leaves the running server alone", () => {
    expect(install(context)).toBe(0);
    answer("systemctl", "is-active", 0, "active");
    chmodSync(unitPath(context), 0o600);
    takeCalls();
    expect(install(context)).toBe(0);
    const calls = takeCalls();
    expect(calls).not.toContain(`systemctl --user restart ${unit}`);
    expect(calls).toContain(`systemctl --user start ${unit}`);
    expect(statSync(unitPath(context)).mode & 0o777).toBe(0o644);
  });

  test("a changed unit is restarted when it is running", () => {
    expect(install(context)).toBe(0);
    answer("systemctl", "is-active", 0, "active");
    takeCalls();
    context.nodePath = "/opt/other-node/bin/node";
    expect(install(context)).toBe(0);
    const calls = takeCalls();
    expect(calls).toContain(`systemctl --user restart ${unit}`);
    expect(calls).not.toContain(`systemctl --user start ${unit}`);
    expect(readFileSync(unitPath(context), "utf8")).toContain("/opt/other-node/bin/node");
  });

  test("lingering that cannot be turned on gives a warning and code 0", () => {
    answer("loginctl", "enable-linger", 1, "Access denied");
    expect(install(context)).toBe(0);
    expect(out).toContain("Starts with this computer: no");
    expect(err.join("\n")).toMatch(/^Warning: the server could not be set to keep running/m);
    expect(err.join("\n")).toMatch(/only at your first login and stop at your last logout/);
    expect(err.join("\n")).toContain("sudo loginctl enable-linger tester");
  });

  test("no user service manager gives code 1 and writes nothing", () => {
    answer("systemctl", "show", 1, "Failed to connect to bus: No medium found");
    expect(install(context)).toBe(1);
    expect(err.join("\n")).toMatch(/Cannot reach your user service manager.*Failed to connect/);
    expect(existsSync(unitPath(context))).toBe(false);
    expect(takeCalls()).toEqual(["systemctl --user show --property=Version"]);
  });

  test("a Node path that systemd cannot run is refused before anything is written", () => {
    context.nodePath = '/opt/"node"/bin/node';
    expect(install(context)).toBe(1);
    expect(err.join("\n")).toMatch(
      /Cannot install the user service with this Node.*a double quote/,
    );
    expect(existsSync(unitPath(context))).toBe(false);
    expect(takeCalls()).toEqual([]);
  });

  test("a missing systemctl gives code 1", () => {
    context.env.PATH = join(root, "empty");
    expect(install(context)).toBe(1);
    expect(err.join("\n")).toMatch(/Cannot reach your user service manager/);
  });

  test("XDG_RUNTIME_DIR is set to the user's runtime folder when it was missing", () => {
    delete context.env.XDG_RUNTIME_DIR;
    expect(install(context)).toBe(0);
    const expected = join(root, "run-user", String(uid));
    expect(new Set(runtimeDirs())).toEqual(new Set([expected]));
  });

  test("XDG_RUNTIME_DIR stays unset when the runtime folder does not exist", () => {
    delete context.env.XDG_RUNTIME_DIR;
    context.runtimeBase = join(root, "missing");
    install(context);
    expect(new Set(runtimeDirs())).toEqual(new Set(["unset"]));
  });
});

describe("uninstall", () => {
  test("stops, disables and removes the unit, and leaves the data folder and lingering", () => {
    expect(install(context)).toBe(0);
    const dataDir = join(context.home, ".whaleshark");
    mkdirSync(dataDir, { recursive: true });
    takeCalls();
    expect(uninstall(context, join(context.home, ".whaleshark"))).toBe(0);
    expect(existsSync(unitPath(context))).toBe(false);
    expect(existsSync(dataDir)).toBe(true);
    expect(out.at(-1)).toBe(
      "The program folder, the data folder and the setting that keeps the server running after you log out are unchanged.",
    );
    expect(takeCalls()).toEqual([
      "systemctl --user show --property=Version",
      `systemctl --user stop ${unit}`,
      `systemctl --user disable ${unit}`,
      "systemctl --user daemon-reload",
    ]);
  });

  test("says where to end a sign-in to Tailscale that stays in the data folder", () => {
    expect(install(context)).toBe(0);
    const dataDir = join(context.home, ".whaleshark");
    mkdirSync(join(dataDir, "guest-way", "own", "device"), { recursive: true });
    expect(uninstall(context, dataDir)).toBe(0);
    expect(out.at(-1)).toContain("https://login.tailscale.com/admin/machines");
  });

  test("says so and exits with 0 when nothing is installed", () => {
    expect(uninstall(context, join(context.home, ".whaleshark"))).toBe(0);
    expect(out.join("\n")).toMatch(/not installed/);
    expect(takeCalls()).toEqual([]);
  });

  test("no user service manager gives code 1 and keeps the unit", () => {
    expect(install(context)).toBe(0);
    answer("systemctl", "show", 1, "Failed to connect to bus");
    expect(uninstall(context, join(context.home, ".whaleshark"))).toBe(1);
    expect(existsSync(unitPath(context))).toBe(true);
  });
});

describe("status", () => {
  let server: Server | undefined;
  const dataDir = () => join(root, "data");

  afterEach(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
    server = undefined;
  });

  async function listen(protocol = 1) {
    mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    server = await listenFakeServer(join(dataDir(), "server.sock"), protocol);
  }

  test("reports each state and exits with 0 when a server answers", async () => {
    expect(install(context)).toBe(0);
    answer("systemctl", "is-enabled", 0, "enabled");
    answer("systemctl", "is-active", 0, "active");
    answer("loginctl", "show-user", 0, "yes");
    await listen();
    out.length = 0;
    expect(await status(context, dataDir())).toBe(0);
    expect(out).toEqual([
      `Installed: yes, ${unitPath(context)}`,
      'Program: checkout at "/checkout"',
      "Enabled: yes",
      "Running: yes",
      "Starts with this computer: yes",
      `Socket: ${join(dataDir(), "server.sock")}`,
      "Server answers: yes",
      "Server version: 9.9.9",
      "Server protocol: 1",
    ]);
  });

  test("reports an incompatible server with both protocols and exits with 1", async () => {
    await listen(2);
    expect(await status(context, dataDir())).toBe(1);
    expect(out.slice(-4)).toEqual([
      `Socket: ${join(dataDir(), "server.sock")}`,
      "Server answers: no, the server is incompatible",
      "Server version: 9.9.9",
      "Server protocol: 2, and this command speaks protocol 1",
    ]);
  });

  test("a socket that accepts and says nothing does not count as answering", async () => {
    mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
    let accept!: () => void;
    const accepted = new Promise<void>((resolve) => {
      accept = resolve;
    });
    server = createServer((connection) => {
      connection.resume();
      accept();
    });
    await new Promise<void>((resolve) => server?.listen(join(dataDir(), "server.sock"), resolve));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const answer = status(context, dataDir(), 200);
      await accepted;
      await vi.advanceTimersByTimeAsync(199);
      expect(out).not.toContain("Server answers: no");
      await vi.advanceTimersByTimeAsync(1);
      expect(out.at(-1)).toBe("Server answers: no");
      expect(await answer).toBe(1);
    } finally {
      vi.runAllTimers();
      vi.useRealTimers();
    }
  });

  test("Windows status waits until the deadline when a pipe authenticates but stays silent", async () => {
    const { system } = standIn();
    const folder = "C:\\data";
    let received!: () => void;
    const hello = new Promise<void>((resolve) => {
      received = resolve;
    });
    const listener = await listenWindows(folder, system, (socket) => socket.once("data", received));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const result = vi.fn();
      const checking = checkServer(folder, 200, system).then(result);
      await hello;
      await vi.advanceTimersByTimeAsync(199);
      expect(result).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toHaveBeenCalledExactlyOnceWith({ kind: "no_answer" });
      await checking;
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      listener.close();
      vi.useRealTimers();
    }
  });

  test("reports a missing service and exits with 1 when nothing answers", async () => {
    answer("systemctl", "is-enabled", 1, "not-found");
    answer("systemctl", "is-active", 3, "inactive");
    expect(await status(context, dataDir())).toBe(1);
    expect(out).toEqual([
      "Installed: no",
      "Program: none",
      "Enabled: no",
      "Running: no",
      "Starts with this computer: no, it stops when you log out",
      `Socket: ${join(dataDir(), "server.sock")}`,
      "Server answers: no",
    ]);
    expect(existsSync(dataDir())).toBe(false);
  });

  test("reports a unit that is too large to read as unknown", async () => {
    mkdirSync(join(root, "config", "systemd", "user"), { recursive: true });
    writeFileSync(unitPath(context), `ExecStart=/bin/true\n${"#".repeat(70_000)}\n`);
    await status(context, dataDir());
    expect(out[1]).toBe("Program: unknown, the unit is larger than 65536 bytes");
  });

  test("says when the service is not enabled although lingering is on", async () => {
    answer("loginctl", "show-user", 0, "yes");
    await status(context, dataDir());
    expect(out).toContain("Starts with this computer: no, the service is not enabled");
  });

  test("without a user service manager the service lines say so and the socket lines work", async () => {
    answer("systemctl", "show", 1, "Failed to connect to bus");
    await listen();
    expect(await status(context, dataDir())).toBe(0);
    expect(out[2]).toMatch(/^Enabled: unknown, the user service manager cannot be reached/);
    expect(out[3]).toMatch(/^Running: unknown/);
    expect(out[4]).toMatch(/^Starts with this computer: unknown/);
    expect(out.slice(5)).toEqual([
      `Socket: ${join(dataDir(), "server.sock")}`,
      "Server answers: yes",
      "Server version: 9.9.9",
      "Server protocol: 1",
    ]);
    expect(takeCalls()).toEqual(["systemctl --user show --property=Version"]);
  });
});

test.each(["answers", "incompatible", "invalid", "stale", "closed", "wrong token"])(
  "Windows server status with %s",
  async (kind) => {
    const { system, records } = standIn();
    const folder = "D:\\private";
    const path = folder + "\\server.pipe.json";
    const listener = await listenWindows(
      folder,
      system,
      kind === "closed"
        ? (socket) => socket.destroy()
        : fakeServer(kind === "incompatible" ? 2 : 1, "9.9.9", () => ({})),
    );
    try {
      const saved = system.files.read(path);
      if (kind === "stale") listener.close();
      if (kind === "invalid") saved.text = "{}";
      if (kind === "wrong token") {
        const copy = JSON.parse(saved.text);
        copy.token = "0".repeat(64);
        saved.text = JSON.stringify(copy);
      }
      records.set(path, saved);
      expect(await serverStatus(folder, (line) => out.push(line), system)).toBe(
        kind === "answers" ? 0 : 1,
      );
      const lines =
        kind === "answers"
          ? ["Server answers: yes", "Server version: 9.9.9", "Server protocol: 1"]
          : kind === "incompatible"
            ? [
                "Server answers: no, the server is incompatible",
                "Server version: 9.9.9",
                "Server protocol: 2, and this command speaks protocol 1",
              ]
            : ["Server answers: no"];
      expect(out).toEqual(["Discovery file: " + path, ...lines]);
      expect(system.files.read(path)).toEqual(saved);
    } finally {
      listener.close();
    }
  },
);
