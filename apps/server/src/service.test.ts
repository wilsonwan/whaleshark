import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { install, status, uninstall, unitPath, type ServiceContext } from "./service.ts";
import { listenFakeServer, temporaryFolder } from "./test-support.ts";
import { unitText } from "./unit.ts";

/**
 * A fake `systemctl` and `loginctl`. Each records its environment's XDG_RUNTIME_DIR and its
 * arguments, and answers from a file named after the program and its subcommand: the first line
 * is the exit code and the rest is printed. With no such file it prints nothing and exits with 0.
 */
const fakeProgram = `#!/bin/sh
name=$(basename "$0")
printf '%s|%s\\n' "\${XDG_RUNTIME_DIR-unset}" "$name $*" >> "$FAKE_DIR/calls"
sub=
for arg in "$@"; do case "$arg" in -*) ;; *) sub=$arg; break ;; esac; done
answer="$FAKE_DIR/answers/$name-$sub"
if [ -f "$answer" ]; then
  tail -n +2 "$answer"
  exit "$(head -n 1 "$answer")"
fi
exit 0
`;

const uid = process.getuid?.() ?? 1000;
let root: string;
let removeRoot: () => Promise<void>;
let fakeDir: string;
let out: string[];
let err: string[];
let context: ServiceContext;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  fakeDir = join(root, "fake");
  mkdirSync(join(fakeDir, "bin"), { recursive: true });
  mkdirSync(join(fakeDir, "answers"));
  for (const name of ["systemctl", "loginctl"]) {
    writeFileSync(join(fakeDir, "bin", name), fakeProgram, { mode: 0o755 });
  }
  const runtimeBase = join(root, "run-user");
  mkdirSync(join(runtimeBase, String(uid)), { recursive: true, mode: 0o700 });
  out = [];
  err = [];
  context = {
    env: {
      PATH: `${join(fakeDir, "bin")}:${process.env.PATH}`,
      FAKE_DIR: fakeDir,
      XDG_RUNTIME_DIR: `/run/user/${uid}`,
      XDG_CONFIG_HOME: join(root, "config"),
    },
    uid,
    username: "tester",
    home: join(root, "home"),
    runtimeBase,
    nodePath: "/opt/node/bin/node",
    entryPath: "/checkout/apps/server/src/main.ts",
    out: (line) => out.push(line),
    err: (line) => err.push(line),
  };
  answer("loginctl", "show-user", 0, "no");
});

afterEach(async () => {
  await removeRoot();
});

function answer(program: string, subcommand: string, code: number, output = "") {
  writeFileSync(join(fakeDir, "answers", `${program}-${subcommand}`), `${code}\n${output}`);
}

/** The calls made so far, as "program arguments", and then forgotten. */
function takeCalls(): string[] {
  const path = join(fakeDir, "calls");
  if (!existsSync(path)) return [];
  const calls = readFileSync(path, "utf8").trim().split("\n");
  writeFileSync(path, "");
  return calls.filter(Boolean).map((call) => call.slice(call.indexOf("|") + 1));
}

function runtimeDirs(): string[] {
  const path = join(fakeDir, "calls");
  return readFileSync(path, "utf8")
    .trim()
    .split("\n")
    .map((call) => call.slice(0, call.indexOf("|")));
}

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
    expect(out).toContain("Starts with the machine: yes");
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
    expect(out).toContain("Starts with the machine: no");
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
    expect(uninstall(context)).toBe(0);
    expect(existsSync(unitPath(context))).toBe(false);
    expect(existsSync(dataDir)).toBe(true);
    expect(takeCalls()).toEqual([
      "systemctl --user show --property=Version",
      `systemctl --user stop ${unit}`,
      `systemctl --user disable ${unit}`,
      "systemctl --user daemon-reload",
    ]);
  });

  test("says so and exits with 0 when nothing is installed", () => {
    expect(uninstall(context)).toBe(0);
    expect(out.join("\n")).toMatch(/not installed/);
    expect(takeCalls()).toEqual([]);
  });

  test("no user service manager gives code 1 and keeps the unit", () => {
    expect(install(context)).toBe(0);
    answer("systemctl", "show", 1, "Failed to connect to bus");
    expect(uninstall(context)).toBe(1);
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

  /** Listens with a fake server that speaks the protocol with the given major version. */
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
    out = [];
    expect(await status(context, dataDir())).toBe(0);
    expect(out).toEqual([
      `Installed: yes, ${unitPath(context)}`,
      "Enabled: yes",
      "Running: yes",
      "Starts with the machine: yes",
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
    // It reads and discards, so that it sees the client close.
    server = createServer((connection) => connection.resume());
    await new Promise<void>((resolve) => server?.listen(join(dataDir(), "server.sock"), resolve));
    const startedAt = Date.now();
    expect(await status(context, dataDir())).toBe(1);
    expect(Date.now() - startedAt).toBeLessThan(4000);
    expect(out.at(-1)).toBe("Server answers: no");
  });

  test("reports a missing service and exits with 1 when nothing answers", async () => {
    answer("systemctl", "is-enabled", 1, "not-found");
    answer("systemctl", "is-active", 3, "inactive");
    expect(await status(context, dataDir())).toBe(1);
    expect(out).toEqual([
      "Installed: no",
      "Enabled: no",
      "Running: no",
      "Starts with the machine: no, lingering is off",
      `Socket: ${join(dataDir(), "server.sock")}`,
      "Server answers: no",
    ]);
    expect(existsSync(dataDir())).toBe(false);
  });

  test("says when the service is not enabled although lingering is on", async () => {
    answer("loginctl", "show-user", 0, "yes");
    await status(context, dataDir());
    expect(out).toContain("Starts with the machine: no, the service is not enabled");
  });

  test("without a user service manager the service lines say so and the socket lines work", async () => {
    answer("systemctl", "show", 1, "Failed to connect to bus");
    await listen();
    expect(await status(context, dataDir())).toBe(0);
    expect(out[1]).toMatch(/^Enabled: unknown, the user service manager cannot be reached/);
    expect(out[2]).toMatch(/^Running: unknown/);
    expect(out[3]).toMatch(/^Starts with the machine: unknown/);
    expect(out.slice(4)).toEqual([
      `Socket: ${join(dataDir(), "server.sock")}`,
      "Server answers: yes",
      "Server version: 9.9.9",
      "Server protocol: 1",
    ]);
    expect(takeCalls()).toEqual(["systemctl --user show --property=Version"]);
  });
});
