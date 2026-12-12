import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server, utils, type ParsedKey } from "ssh2";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import type { ServerConnection } from "../server-connection";
import { AskpassServer, type Prompt } from "./askpass-server";
import { killRunningSsh } from "./carrier";
import { endsWithApp, sshArguments, sshSpawnOptions } from "./command";
import { checkOpenSsh } from "./openssh";
import { sshLinks } from "./link";
import { maxControlPathBytes } from "./private-folder";
import { writeServerShim } from "./stand-in";
import {
  entry,
  helper,
  serverMain,
  startServer,
  temporaryFolder,
  trackedSpawn,
  until,
  untilState,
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
  connections: number;
  authenticated: number;
  commands: string[];
  hostKey: { private: string; public: string };
  close(): Promise<void>;
}

/** `ssh2` sometimes makes a private key that it cannot read itself. */
function generateKey(passphrase?: string) {
  for (;;) {
    const pair = utils.generateKeyPairSync(
      "ed25519",
      passphrase ? { passphrase, cipher: "aes256-ctr", rounds: 16 } : {},
    );
    if (!(utils.parseKey(pair.private, passphrase) instanceof Error)) return pair;
  }
}

async function startSshServer(options: {
  home: string;
  authorized: ParsedKey;
  password?: string;
  loginOutput?: string;
  loginHangs?: boolean;
  address?: string;
}): Promise<SshServer> {
  const hostKey = generateKey();
  const state = { connections: 0, authenticated: 0, commands: [] as string[] };
  const running = new Set<ReturnType<typeof spawn>>();
  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    state.connections++;
    client.on("error", () => {});
    client.on("authentication", (context) => {
      if (options.password !== undefined) {
        if (
          context.method === "password" &&
          context.username === "tester" &&
          context.password === options.password
        ) {
          state.authenticated++;
          context.accept();
        } else context.reject(["password"]);
        return;
      }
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
        if (options.loginOutput) stream.write(options.loginOutput);
        if (options.loginHangs) return;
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
    server.listen(0, options.address ?? "127.0.0.1", () =>
      resolve((server.address() as { port: number }).port),
    );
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
let prompts: AskpassServer;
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
const processes = trackedSpawn();

function writeConfig(options: { knownHost?: string; key?: string; password?: boolean } = {}) {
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
      options.password ? "  PasswordAuthentication yes" : "  PasswordAuthentication no",
      "  KbdInteractiveAuthentication no",
      "",
    ].join("\n"),
  );
}

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  prompts = new AskpassServer();
  home = join(root, "home");
  dataDir = join(home, ".whaleshark");
  mkdirSync(dataDir, { recursive: true });
  run = join(root, "run");
  mkdirSync(run, { mode: 0o700 });
  configFile = join(root, "ssh_config");
  identity = generateKey();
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
  prompts.close();
  await ssh?.close();
  ssh = undefined;
  await whaleshark?.stop();
  whaleshark = undefined;
  processes.killAll();
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});

function connect(overrides: Partial<MachineEntry> = {}, person = false) {
  const machine: MachineEntry = {
    ...entry,
    host: "127.0.0.1",
    user: "tester",
    port: ssh!.port,
    ...overrides,
  };
  const links = sshLinks({
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    prompts,
    env: { PATH: process.env.PATH, XDG_RUNTIME_DIR: run, HOME: home },
    spawn: processes.spawn,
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
  connection.start(person ? "person" : "background");
  return { connection, machine, links };
}

/** Runs a command through the control socket, as a later command of the app does. */
function runThrough(control: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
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
}

const controlOf = (folder = run) => join(folder, "whaleshark-app", `${entry.id}.ctl`);

describe.skipIf(!usable)("the system ssh against an SSH server in the test process", () => {
  test.each(["host-key", "password", "passphrase"] as const)(
    "signs in after answering the %s dialog",
    async (kind) => {
      const secret = randomBytes(20).toString("hex");
      if (kind === "host-key") writeConfig();
      else {
        await ssh!.close();
        if (kind === "passphrase") {
          identity = generateKey(secret);
          authorized = utils.parseKey(identity.public) as ParsedKey;
        }
        ssh = await startSshServer({
          home,
          authorized,
          password: kind === "password" ? secret : undefined,
        });
        writeConfig({
          knownHost: `[127.0.0.1]:${ssh.port} ${ssh.hostKey.public}`,
          password: kind === "password",
        });
      }
      whaleshark = await startServer(dataDir, home);
      expect(await prompts.listen(join(run, "whaleshark-app"), process.execPath, helper)).toBe(
        true,
      );
      let question: Prompt | null = null;
      const page = {
        show: (value: Prompt | null) => {
          question = value;
        },
        open: vi.fn(),
      };
      prompts.attach(page);
      const { connection } = connect({}, true);
      await until(
        () => question !== null || connection.state.state !== "connecting",
        "the SSH question",
      );
      const shown = question as Prompt | null;
      expect(shown?.kind).toBe(kind);
      if (!shown) throw new Error("No question");
      prompts.respond(
        page,
        "answer",
        shown.machine,
        shown.id,
        kind === "host-key" ? "yes" : secret,
      );
      await untilState(connection, (s) => s.state === "connected", "connected");
      expect(ssh!.authenticated).toBe(1);
      expect(question).toBeNull();
      if (kind === "host-key")
        expect(readFileSync(join(root, "known_hosts"), "utf8")).toContain(
          ssh!.hostKey.public.split(" ")[1].trim(),
        );
    },
  );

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
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    const output = await runThrough(controlOf());
    expect(output).toBe("shared-21\n");
    expect(ssh!.commands).toHaveLength(2);
    expect(ssh!.connections).toBe(1);
    expect(ssh!.authenticated).toBe(1);
  });

  test("a control socket left by an app that was killed is replaced, and the new link is the master", async () => {
    whaleshark = await startServer(dataDir, home);
    const left = sshArguments(
      { ...entry, host: "127.0.0.1", user: "tester", port: ssh!.port },
      controlOf(),
      { extraArgs: ["-F", configFile] },
    );
    if (!left.ok) throw new Error(left.message);
    mkdirSync(join(run, "whaleshark-app"), { mode: 0o700 });
    const old = processes.spawn("ssh", left.args, sshSpawnOptions({ PATH: process.env.PATH }));
    const ended = new Promise((resolve) => old.once("exit", resolve));
    await until(() => existsSync(controlOf()), "the first control socket");
    old.kill("SIGKILL");
    await ended;
    expect(existsSync(controlOf())).toBe(true);
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    const signedIn = ssh!.authenticated;
    expect(await runThrough(controlOf())).toBe("shared-21\n");
    expect(ssh!.authenticated).toBe(signedIn);
  });

  test("a link whose ssh was killed comes back as the master", async () => {
    whaleshark = await startServer(dataDir, home);
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    processes.last().kill("SIGKILL");
    await untilState(
      connection,
      (s) => s.state === "connected" && s.connection === 2,
      "connected again",
    );
    const signedIn = ssh!.authenticated;
    expect(await runThrough(controlOf())).toBe("shared-21\n");
    expect(ssh!.authenticated).toBe(signedIn);
  });

  test("a quit leaves no control socket", async () => {
    whaleshark = await startServer(dataDir, home);
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    expect(existsSync(controlOf())).toBe(true);
    connection.close();
    killRunningSsh();
    expect(existsSync(controlOf())).toBe(false);
  });

  test("the longest control path the app allows connects", async () => {
    whaleshark = await startServer(dataDir, home);
    const rest = controlOf(join(root, "r")).length - 1;
    run = join(root, "r".repeat(maxControlPathBytes - rest));
    mkdirSync(run, { mode: 0o700 });
    expect(controlOf()).toHaveLength(maxControlPathBytes);
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    expect(existsSync(controlOf())).toBe(true);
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
    const other = generateKey();
    writeConfig({ knownHost: `[127.0.0.1]:${ssh!.port} ${other.public}` });
    const { connection } = connect();
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "host-key-changed" });
  });

  test("a key the machine does not know needs the person", async () => {
    const stranger = generateKey();
    writeConfig({
      knownHost: `[127.0.0.1]:${ssh!.port} ${ssh!.hostKey.public}`,
      key: stranger.private,
    });
    const { connection } = connect();
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "auth" });
    expect(log).toContain(`SSH ${entry.id}: auth (exit 255)`);
  });

  test("a port nothing listens on is refused", async () => {
    const { connection } = connect({ port: 1 });
    const state = await untilState(connection, (s) => s.state === "unavailable", "unavailable");
    expect(state).toMatchObject({ message: "Connection refused" });
  });

  test("an IPv6 address in brackets connects", async () => {
    whaleshark = await startServer(dataDir, home);
    await ssh!.close();
    ssh = await startSshServer({ home, authorized, address: "::1" });
    writeConfig({ knownHost: `[::1]:${ssh.port} ${ssh.hostKey.public}` });
    const { connection } = connect({ host: "[::1]" });
    await untilState(connection, (s) => s.state === "connected", "connected");
  });

  test("an ssh whose app is killed while the login script hangs ends", async () => {
    await ssh!.close();
    ssh = await startSshServer({ home, authorized, loginHangs: true });
    writeConfig({ knownHost: `[127.0.0.1]:${ssh.port} ${ssh.hostKey.public}` });
    const launcher = await endsWithApp(process.env);
    const command = sshArguments(
      { ...entry, host: "127.0.0.1", user: "tester", port: ssh.port },
      join(run, "app.ctl"),
      { extraArgs: ["-F", configFile] },
    );
    if (!command.ok) throw new Error(command.message);
    const [file = "", ...args] = [...launcher, "ssh", ...command.args];
    const program = `require("node:child_process").spawn(${JSON.stringify(file)}, ${JSON.stringify(args)}, ${JSON.stringify(sshSpawnOptions({ PATH: process.env.PATH }))}); setInterval(() => {}, 1 << 30);`;
    const app = spawn(process.execPath, ["-e", program], { stdio: "ignore" });
    await until(() => ssh!.commands.length === 1, "the login to start");
    app.kill("SIGKILL");
    await until(() => processesWith(root).length === 0, "the ssh to end after its app died");
  });

  test("a login script that prints before the command does not reach the protocol", async () => {
    whaleshark = await startServer(dataDir, home);
    await ssh!.close();
    ssh = await startSshServer({
      home,
      authorized,
      loginOutput: "Welcome to the box\n".repeat(100),
    });
    writeConfig({ knownHost: `[127.0.0.1]:${ssh.port} ${ssh.hostKey.public}` });
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
  });
});
