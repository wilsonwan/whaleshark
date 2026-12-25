import { spawn } from "node:child_process";
import { once } from "node:events";
import { connect as connectNet, createServer, type Socket } from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Server, utils, type Connection, type ParsedKey } from "ssh2";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import type { ForwardEndpoint, StreamResult } from "@whaleshark/protocol";
import { socketEndpoint } from "../browser/endpoint";
import type { ServerConnection } from "../server-connection";
import type { ConnectionState } from "../server-state";
import { AskpassServer, type Prompt } from "./askpass-server";
import { endsWithApp, sshArguments, sshSpawnOptions } from "./command";
import { HubWays } from "./hub-ways";
import { checkOpenSsh } from "./openssh";
import { sshLinks, type SshLinkOptions } from "./link";
import { OwnSshFiles } from "./own-files";
import { maxControlPathBytes } from "./private-folder";
import { writeServerShim } from "./stand-in";
import {
  entry,
  fastBackoff,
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
  hostKey: HostKeyPair;
  /** Ends what is connected, and answers nobody any more. */
  leave(): Promise<void>;
  close(): Promise<void>;
}

type HostKeyPair = { private: string; public: string };

/** `ssh2` sometimes makes a private key that it cannot read itself. */
function generateKey() {
  for (;;) {
    const pair = utils.generateKeyPairSync("ed25519");
    if (!(utils.parseKey(pair.private) instanceof Error)) return pair;
  }
}

async function startSshServer(options: {
  home: string;
  authorized: ParsedKey;
  password?: string;
  loginOutput?: string;
  loginHangs?: boolean;
  address?: string;
  port?: number;
  hostKey?: HostKeyPair;
}): Promise<SshServer> {
  const hostKey = options.hostKey ?? generateKey();
  const state = { connections: 0, authenticated: 0, commands: [] as string[] };
  const running = new Set<ReturnType<typeof spawn>>();
  const clients = new Set<Connection>();
  const server = new Server({ hostKeys: [hostKey.private] }, (client) => {
    state.connections++;
    clients.add(client);
    client.once("close", () => clients.delete(client));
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
    server.listen(options.port ?? 0, options.address ?? "127.0.0.1", () =>
      resolve((server.address() as { port: number }).port),
    );
  });
  const close = async () => {
    for (const child of running) child.kill("SIGKILL");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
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
    close,
    leave() {
      for (const client of clients) client.end();
      return close();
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
let shared: { remove: () => Promise<void>; home: string } | undefined;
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

beforeAll(async () => {
  if (!usable) return;
  const folder = await temporaryFolder();
  shared = { remove: folder.remove, home: join(folder.path, "home") };
  dataDir = join(shared.home, ".whaleshark");
  mkdirSync(dataDir, { recursive: true });
  whaleshark = await startServer(dataDir, shared.home);
});

afterAll(async () => {
  await whaleshark?.stop();
  await shared?.remove();
});

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  prompts = new AskpassServer();
  home = join(root, "home");
  mkdirSync(home);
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
  processes.killAll();
  await until(() => processesWith(root).length === 0, "every process of the test to end");
  await removeRoot();
});

function connect(
  overrides: Partial<MachineEntry> = {},
  person = false,
  hubWays?: HubWays,
  more: Pick<SshLinkOptions, "files" | "acceptsWay"> = {},
) {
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
    backoff: fastBackoff,
    extraArgs: ["-F", configFile],
    hubWays,
    ...more,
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

function runThrough(control: string, port = ssh!.port): Promise<string> {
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
        String(port),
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

const computer = "1f0e8c52-7a3b-4d69-9c1e-0b2a4d6f8e10";

/** Bytes go one way until the first end. */
function pump(from: ForwardEndpoint, to: ForwardEndpoint) {
  from.read(from.readSize, (data) =>
    data ? to.write(data, () => pump(from, to)) : to.end(() => {}),
  );
}

/** A hub that leads to the SSH server of the test. */
async function hubHere() {
  expect(await prompts.listen(join(run, "whaleshark-app"), process.execPath, helper)).toBe(true);
  const streams = new Set<Socket>();
  const asked: string[] = [];
  const state: { refusal?: StreamResult } = {};
  const hubWays = new HubWays({
    prompts,
    log: (line) => log.push(line),
    connection: (machine) =>
      machine === "hub"
        ? {
            openComputer: (id, device) => {
              asked.push(id);
              if (state.refusal)
                return { result: Promise.resolve(state.refusal), reset: () => device.destroy() };
              const socket = connectNet(ssh!.port, "127.0.0.1");
              streams.add(socket);
              const reset = () => {
                socket.destroy();
                device.destroy();
              };
              socket.on("error", reset);
              socket.once("close", () => {
                streams.delete(socket);
                device.destroy();
              });
              const there = socketEndpoint(
                socket,
                () => !socket.destroyed,
                reset,
                () => {},
              );
              pump(device, there);
              pump(there, device);
              return { result: Promise.resolve("ok" as const), reset };
            },
          }
        : undefined,
  });
  hubWays.use({ hub: "hub", computers: [computer] });
  return { hubWays, streams, asked, state };
}

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const controlOf = (folder = run) => join(folder, "whaleshark-app", `${entry.id}.ctl`);

describe.skipIf(!usable)("the system ssh against an SSH server in the test process", () => {
  test.each(["host-key", "password"] as const)(
    "signs in after answering the %s dialog",
    async (kind) => {
      const secret = randomBytes(20).toString("hex");
      if (kind === "host-key") writeConfig();
      else {
        await ssh!.close();
        ssh = await startSshServer({ home, authorized, password: secret });
        writeConfig({
          knownHost: `[127.0.0.1]:${ssh.port} ${ssh.hostKey.public}`,
          password: true,
        });
      }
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

  test("a control socket left by an app that was killed is replaced, and the new link is the master", async () => {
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

  test("the longest control path the app allows connects", async () => {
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

  test("the hub leads to a computer that does not answer, and the next connection is direct again", async () => {
    const port = await freePort();
    writeConfig({ knownHost: `[127.0.0.1]:${port} ${ssh!.hostKey.public}` });
    const { hubWays, streams, asked } = await hubHere();
    const { connection, links } = connect({ port, serverId: computer }, false, hubWays);
    const states: ConnectionState[] = [];
    connection.onStateChange((state) => states.push(state));
    const first = await untilState(connection, (s) => s.state === "connected", "connected");
    expect(first).toMatchObject({ connection: 1, throughHub: true });
    expect(states).toEqual([first]);
    expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
    const signedIn = ssh!.authenticated;
    const printed = await links.commands.get(connection)!(async (_deps, live) => live);
    expect(printed).toBe(true);
    expect(await runThrough(controlOf(), port)).toBe("shared-21\n");
    expect(ssh!.authenticated).toBe(signedIn);

    const back = createServer((socket) => {
      const there = connectNet(ssh!.port, "127.0.0.1");
      for (const end of [socket, there]) end.on("error", () => {});
      socket.pipe(there).pipe(socket);
    }).listen(port, "127.0.0.1");
    await once(back, "listening");
    connection.check(true);
    expect(await connection.request("ping", {})).toMatchObject({ outcome: "result" });
    expect(connection.state).toBe(first);

    for (const stream of streams) stream.destroy();
    const next = await untilState(
      connection,
      (s) => s.state === "connected" && s.connection === 2,
      "the second connection",
    );
    expect(next).not.toHaveProperty("throughHub");
    expect(asked).toEqual([computer]);
    connection.close();
    await new Promise((resolve) => back.close(resolve));
  });

  test("another host key through the hub needs the person, and nothing else is tried", async () => {
    const port = await freePort();
    writeConfig({ knownHost: `[127.0.0.1]:${port} ${generateKey().public}` });
    const { hubWays, asked } = await hubHere();
    const { connection } = connect({ port, serverId: computer }, false, hubWays);
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "host-key-changed" });
    expect(asked).toEqual([computer]);
    expect(ssh!.authenticated).toBe(0);
  });

  test("a person is not asked to accept a host key through the hub", async () => {
    const port = await freePort();
    writeConfig();
    const { hubWays } = await hubHere();
    const show = vi.fn();
    prompts.attach({ show, open: vi.fn() });
    const { connection } = connect({ port, serverId: computer }, true, hubWays);
    const state = await untilState(connection, (s) => s.state === "needs-person", "needs-person");
    expect(state).toMatchObject({ reason: "host-key-unknown" });
    expect(show).not.toHaveBeenCalled();
  });

  test("a hub that cannot lead there leaves why the computer itself did not answer", async () => {
    const { hubWays, state } = await hubHere();
    state.refusal = "offline";
    const { connection } = connect({ port: 1, serverId: computer }, false, hubWays);
    expect(
      await untilState(connection, (s) => s.state === "unavailable", "unavailable"),
    ).toMatchObject({ message: "Connection refused" });
    expect(log).toContain(`The hub did not lead to the computer ${computer}: offline`);
  });
});

describe.skipIf(!usable)("the addresses that the server told, over a real ssh", () => {
  const others: SshServer[] = [];
  const show = vi.fn();
  let known: { id: string };

  beforeEach(async () => {
    const { connection } = connect();
    await untilState(connection, (s) => s.state === "connected", "connected");
    await connection.request("directory.subscribe", {});
    known = connection.directory.server!;
    connection.close();
    show.mockClear();
    prompts.attach({ show, open: vi.fn() });
  });
  afterEach(async () => {
    for (const other of others.splice(0)) await other.close();
  });

  const answersAt = async (
    address: string,
    options: Partial<Parameters<typeof startSshServer>[0]> = {},
  ) => {
    const server = await startSshServer({
      home,
      authorized,
      address,
      hostKey: ssh!.hostKey,
      ...options,
    });
    others.push(server);
    return { server, way: { address, port: server.port } };
  };
  const connectWith = (entry: Partial<MachineEntry>, person = false) =>
    connect({ serverId: known.id, ...entry }, person, undefined, {
      files: new OwnSshFiles(join(root, "own")),
      acceptsWay: () => true,
    });
  const connected = (connection: ServerConnection, count: number) =>
    untilState(
      connection,
      (s) => s.state === "connected" && s.connection === count,
      `connection ${count}`,
    );

  test("lead there after leaving the network of the first one, and it does again after coming back", async () => {
    const { server, way } = await answersAt("127.0.0.2");
    const { connection } = connectWith({ ways: [way] });
    await connected(connection, 1);
    expect(connection.way).toBeUndefined();
    const { port, hostKey } = ssh!;
    await ssh!.leave();
    await connected(connection, 2);
    expect(connection.way).toMatchObject(way);

    ssh = await startSshServer({ home, authorized, port, hostKey });
    await server.leave();
    await connected(connection, 3);
    expect(connection.way).toBeUndefined();
    expect(show).not.toHaveBeenCalled();
  });

  test("are left alone when another machine has them, and the next one is tried", async () => {
    const stranger = await answersAt("127.0.0.2", { hostKey: generateKey() });
    const { way } = await answersAt("127.0.0.3");
    await ssh!.close();
    const { connection } = connectWith({ ways: [stranger.way, way], lastWay: stranger.way }, true);
    await connected(connection, 1);
    expect(connection.way).toMatchObject(way);
    expect(stranger.server.connections).toBe(1);
    expect(stranger.server.authenticated).toBe(0);
    expect(show).not.toHaveBeenCalled();
  });

  test("say nothing of a host key when none of them is the computer", async () => {
    const { way, server } = await answersAt("127.0.0.2", { hostKey: generateKey() });
    await ssh!.close();
    const { connection } = connectWith({ ways: [way] });
    const state = await untilState(connection, (s) => s.state === "unavailable", "unavailable");
    expect(state).toMatchObject({ message: "Connection refused" });
    expect(server.authenticated).toBe(0);
  });

  test("are skipped without a question when they do not let this device in", async () => {
    const password = await answersAt("127.0.0.2", { password: "never asked" });
    const closed = await answersAt("127.0.0.3", {
      authorized: utils.parseKey(generateKey().public) as ParsedKey,
    });
    const { way } = await answersAt("127.0.0.4");
    await ssh!.close();
    const { connection } = connectWith({ ways: [password.way, closed.way, way] }, true);
    await connected(connection, 1);
    expect(connection.way).toMatchObject(way);
    expect(password.server.authenticated + closed.server.authenticated).toBe(0);
    expect(show).not.toHaveBeenCalled();
  });

  test("are not used when another server answers there, although its host key is known", async () => {
    const { way, server } = await answersAt("127.0.0.2");
    await ssh!.close();
    const { connection } = connectWith({ ways: [way], serverId: computer });
    const states: string[] = [];
    connection.onStateChange(({ state }) => states.push(state));
    await untilState(connection, (s) => s.state === "unavailable", "unavailable");
    expect(server.authenticated).toBe(1);
    expect(states).not.toContain("connected");
  });

  test("are not used while no host key of the computer is known", async () => {
    const { way, server } = await answersAt("127.0.0.2");
    writeConfig();
    await ssh!.close();
    const { connection } = connectWith({ ways: [way] });
    await untilState(connection, (s) => s.state === "unavailable", "unavailable");
    expect(server.connections).toBe(0);
  });
});
