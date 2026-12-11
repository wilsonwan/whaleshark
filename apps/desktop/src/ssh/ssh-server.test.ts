import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server, utils, type ParsedKey } from "ssh2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { ServerConnection } from "../server-connection";
import { checkOpenSsh } from "./openssh";
import { sshLinks } from "./link";
import { writeServerShim } from "./stand-in";
import {
  entry,
  serverMain,
  startServer,
  temporaryFolder,
  until,
  untilState,
  killProcessesWith,
  processesWith,
  type ServerProcess,
} from "./test-support";
import type { MachineEntry } from "./entry";

vi.setConfig({ testTimeout: 60_000 });

const check = await checkOpenSsh(process.env);
const usable = check.ok;
if (!usable) {
  console.log(`Skipping the tests over a real ssh: ${check.ok ? "" : check.message}`);
}

interface SshServer {
  port: number;
  /** TCP connections accepted, and sign-ins that were accepted. */
  connections: number;
  authenticated: number;
  commands: string[];
  hostKey: { private: string; public: string };
  close(): Promise<void>;
}

/** An SSH server inside the test process on loopback, which runs each command with `sh -c`. */
async function startSshServer(options: {
  home: string;
  authorized: ParsedKey;
  /** What the machine's login script prints before the command runs. */
  banner?: string;
}): Promise<SshServer> {
  const hostKey = utils.generateKeyPairSync("ed25519");
  const state = { connections: 0, authenticated: 0, commands: [] as string[] };
  const running = new Set<ReturnType<typeof spawn>>();
  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    state.connections++;
    client.on("error", () => {});
    client.on("authentication", (context) => {
      const key = options.authorized;
      if (
        context.method === "publickey" &&
        context.username === "tester" &&
        context.key.algo === key.type &&
        timingSafeEqual(context.key.data, key.getPublicSSH()) &&
        (!context.signature ||
          key.verify(context.blob!, context.signature, context.hashAlgo) === true)
      ) {
        if (context.signature) state.authenticated++;
        context.accept();
      } else context.reject(["publickey"]);
    });
    client.on("session", (accept) => {
      const session = accept();
      session.on("exec", (acceptExec, _reject, info) => {
        state.commands.push(info.command);
        const stream = acceptExec();
        if (options.banner) stream.write(options.banner);
        const child = spawn("sh", ["-c", info.command], {
          env: { PATH: process.env.PATH, HOME: options.home },
          stdio: ["pipe", "pipe", "pipe"],
        });
        running.add(child);
        stream.pipe(child.stdin);
        child.stdin.on("error", () => {});
        child.stdout.pipe(stream);
        child.stderr.pipe(stream.stderr);
        child.once("close", (code) => {
          running.delete(child);
          stream.exit(code ?? 255);
          stream.end();
        });
        stream.once("close", () => child.kill("SIGTERM"));
      });
    });
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port));
  });
  return {
    port,
    get connections() {
      return state.connections;
    },
    get authenticated() {
      return state.authenticated;
    },
    commands: state.commands,
    hostKey,
    async close() {
      for (const child of running) child.kill("SIGKILL");
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

let root: string;
let removeRoot: () => Promise<void>;
let home: string;
let dataDir: string;
let run: string;
let configFile: string;
let ssh: SshServer | undefined;
let whaleshark: ServerProcess | undefined;
let authorized: ParsedKey;
let identity: { private: string; public: string };
const connections: ServerConnection[] = [];
const log: string[] = [];

/** A configuration for `-F`: nothing of the account's own is read, and no agent is used. */
function writeConfig(options: { knownHost?: string; key?: string } = {}) {
  const known = join(root, "known_hosts");
  writeFileSync(known, options.knownHost ?? "");
  const key = join(root, "id");
  writeFileSync(key, options.key ?? identity.private, { mode: 0o600 });
  chmodSync(key, 0o600);
  writeFileSync(
    configFile,
    [
      "Host *",
      `  UserKnownHostsFile ${known}`,
      "  GlobalKnownHostsFile /dev/null",
      `  IdentityFile ${key}`,
      "  IdentitiesOnly yes",
      "  IdentityAgent none",
      "  PasswordAuthentication no",
      "  KbdInteractiveAuthentication no",
      "",
    ].join("\n"),
  );
}

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  home = join(root, "home");
  dataDir = join(home, ".whaleshark");
  mkdirSync(dataDir, { recursive: true });
  run = join(root, "run");
  mkdirSync(run, { mode: 0o700 });
  configFile = join(root, "ssh_config");
  identity = utils.generateKeyPairSync("ed25519");
  authorized = utils.parseKey(identity.public) as ParsedKey;
  writeServerShim(home, { main: serverMain, dataDir });
  log.length = 0;
  if (usable) {
    ssh = await startSshServer({ home, authorized });
    writeConfig({ knownHost: `[127.0.0.1]:${ssh.port} ${ssh.hostKey.public}` });
  }
});

afterEach(async () => {
  for (const connection of connections.splice(0)) connection.close();
  await ssh?.close();
  ssh = undefined;
  await whaleshark?.stop();
  whaleshark = undefined;
  killProcessesWith(root);
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});

function connect(overrides: Partial<MachineEntry> = {}) {
  const machine: MachineEntry = {
    ...entry,
    host: "127.0.0.1",
    user: "tester",
    port: ssh!.port,
    ...overrides,
  };
  const links = sshLinks({
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: run },
    log: (line) => log.push(line),
    random: () => 1,
    extraArgs: ["-F", configFile],
  });
  const connection = links.connect({
    id: machine.id,
    socket: "ssh://tester@127.0.0.1",
    entry: () => machine,
  });
  connections.push(connection);
  connection.start();
  return { connection, machine, links };
}

describe.skipIf(!usable)("the system ssh against an SSH server in the test process", () => {
  test("connects for the first time, says hello and answers a request", async () => {
    whaleshark = await startServer(dataDir, home);
    const { connection } = connect();
    const state = await untilState(connection, (s) => s.state === "connected", "connected");
    expect(state).toMatchObject({ connection: 1, machine: entry.id });
    expect(await connection.request("ping", {})).toMatchObject({
      outcome: "result",
      machine: entry.id,
    });
    expect(ssh!.commands).toHaveLength(1);
    expect(ssh!.commands[0]).toContain("WHALESHARK-ATTACH 1 not-installed");
  });

  test("the server restarting ends the link, and it comes back", async () => {
    whaleshark = await startServer(dataDir, home);
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    await whaleshark.stop();
    await untilState(connection, (s) => s.state === "not-running", "not-running");
    whaleshark = await startServer(dataDir, home);
    await untilState(
      connection,
      (s) => s.state === "connected" && s.connection === 2,
      "connected again",
    );
    expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
  });

  test("a second command shares the link's control socket and signs in no more", async () => {
    whaleshark = await startServer(dataDir, home);
    const { connection, machine } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    const control = join(run, "whaleshark-app", `${machine.id}.ctl`);
    const output = await new Promise<string>((resolve, reject) => {
      const second = spawn(
        "ssh",
        [
          "-F",
          configFile,
          "-o",
          "BatchMode=yes",
          "-o",
          "ControlMaster=no",
          "-o",
          `ControlPath=${control}`,
          "-p",
          String(ssh!.port),
          "-l",
          "tester",
          "--",
          "127.0.0.1",
          "echo shared-$((20+1))",
        ],
        { stdio: ["ignore", "pipe", "pipe"], detached: true },
      );
      let text = "";
      second.stdout.on("data", (chunk: Buffer) => (text += chunk));
      second.once("error", reject);
      second.once("close", () => resolve(text));
    });
    expect(output).toBe("shared-21\n");
    expect(ssh!.commands).toHaveLength(2);
    expect(ssh!.connections).toBe(1);
    expect(ssh!.authenticated).toBe(1);
  });

  test("an unknown host key needs the person, and no further attempt is made", async () => {
    writeConfig();
    const { connection } = connect();
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "host-key-unknown" });
    expect(log).toContain(`SSH ${entry.id}: host-key-unknown (exit 255)`);
    expect(ssh!.authenticated).toBe(0);
    expect(ssh!.commands).toEqual([]);
  });

  test("a changed host key needs the person", async () => {
    const other = utils.generateKeyPairSync("ed25519");
    writeConfig({ knownHost: `[127.0.0.1]:${ssh!.port} ${other.public}` });
    const { connection } = connect();
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "host-key-changed" });
  });

  test("a key the machine does not know needs the person", async () => {
    const stranger = utils.generateKeyPairSync("ed25519");
    writeConfig({
      knownHost: `[127.0.0.1]:${ssh!.port} ${ssh!.hostKey.public}`,
      key: stranger.private,
    });
    const { connection } = connect();
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "auth" });
    expect(log).toContain(`SSH ${entry.id}: auth (exit 255)`);
  });

  test("a port nothing listens on is refused, and a name that does not exist cannot be found", async () => {
    const refused = connect({ port: 1 });
    const state = await untilState(
      refused.connection,
      (s) => s.state === "unavailable",
      "unavailable",
    );
    expect(state).toMatchObject({ message: "Connection refused" });
    const missing = connect({ id: "ba9876543210", host: "no-such-host.invalid" });
    const second = await untilState(
      missing.connection,
      (s) => s.state === "unavailable",
      "unavailable",
    );
    expect(second).toMatchObject({ message: "Cannot find no-such-host.invalid" });
  });

  test("a login script that prints before the command does not reach the protocol", async () => {
    whaleshark = await startServer(dataDir, home);
    await ssh!.close();
    ssh = await startSshServer({ home, authorized, banner: "Welcome to the box\n".repeat(100) });
    writeConfig({ knownHost: `[127.0.0.1]:${ssh.port} ${ssh.hostKey.public}` });
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
  });
});
