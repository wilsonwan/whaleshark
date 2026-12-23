import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vite-plus/test";
import { Forwards } from "../browser/forwards";
import { MachineStore } from "./store";
import { MachineRegistry } from "./machines";
import { sshLinks } from "./link";
import { platformFor } from "../platform";
import { prefix } from "../setup/run";
import { AskpassServer, type Prompt } from "./askpass-server";
import { remoteCommand, sshArguments, sshSpawnOptions, type Askpass } from "./command";
import { OpenSshGate, opensshVersionOk } from "./openssh";
import { entry, temporaryFolder } from "./test-support";

const windows = platformFor("win32");
const question = '-some spaces & % " ^ trailing\\';
const secret = randomBytes(32).toString("hex");

async function checkNativeClient<T extends { gate: OpenSshGate }>(
  env: NodeJS.ProcessEnv,
  open: () => T,
) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const target = open();
    const program = join(env.SystemRoot!, "System32", "OpenSSH", "ssh.exe");
    expect(await target.gate.current()).toEqual({ ok: true, program });
    return { target, program };
  } finally {
    vi.useRealTimers();
  }
}

async function fixture(cleanup: (fn: () => Promise<void>) => void) {
  const { path, remove } = await temporaryFolder();
  const program = join(path, "prompt helper.exe");
  const servers: AskpassServer[] = [];
  cleanup(async () => {
    for (const server of servers) server.close();
    await remove();
  });
  copyFileSync(resolve("apps/desktop/dist/whaleshark-askpass.exe"), program);
  const env = {
    SystemRoot: process.env.SystemRoot!,
    PATH: join(process.env.SystemRoot!, "System32"),
    TEMP: path,
    TMP: path,
    HOME: path,
    USERPROFILE: path,
    ProgramData: path,
  };
  async function run(
    command: string,
    args: string[],
    input: Buffer,
    askpass?: Askpass,
    lead?: Askpass,
  ) {
    const child = spawn(command, args, {
      ...sshSpawnOptions(env, askpass, windows, lead),
      cwd: path,
      timeout: 20000,
    });
    const out: Buffer[] = [],
      err: Buffer[] = [];
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => err.push(chunk));
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    const [code] = await once(child, "close");
    return { code, out: Buffer.concat(out), err: Buffer.concat(err).toString() };
  }
  async function listen() {
    const server = new AskpassServer();
    servers.push(server);
    expect(await server.listen("", "", program, windows)).toBe(true);
    const shown: Prompt[] = [];
    const page = {
      show(prompt: Prompt | null) {
        if (!prompt) return;
        shown.push(prompt);
        server.respond(
          page,
          prompt.text === question || prompt.kind === "password" ? "answer" : "cancel",
          prompt.machine,
          prompt.id,
          secret,
        );
      },
      open: vi.fn(),
    };
    server.attach(page);
    const begin = () => {
      const signIn = server.begin(entry, vi.fn(), () => signIn.end())!;
      return signIn;
    };
    return { begin, shown, server };
  }
  return { path, env, run, listen, program };
}

function isolatedConfig(path: string, env: NodeJS.ProcessEnv) {
  const known = join(path, "hosts"),
    global = join(path, "global"),
    config = join(path, "config");
  writeFileSync(global, "");
  Object.assign(env, {
    TEST_KNOWN_HOSTS: known,
    TEST_DIGEST: createHash("sha256").update(secret).digest("hex"),
  });
  const peer = fileURLToPath(new URL("./windows-peer.ts", import.meta.url));
  const quote = (file: string) => '"' + file.replaceAll("\\", "/") + '"';
  writeFileSync(
    config,
    [
      "Host *",
      "ProxyCommand " + quote(process.execPath) + " " + quote(peer),
      "UserKnownHostsFile " + quote(known),
      "GlobalKnownHostsFile " + quote(global),
      "UpdateHostKeys no",
      "CheckHostIP no",
      "VerifyHostKeyDNS no",
      "IdentityAgent none",
      "IdentityFile none",
      "IdentitiesOnly yes",
      "PubkeyAuthentication no",
      "KbdInteractiveAuthentication no",
      "PasswordAuthentication yes",
      "PreferredAuthentications password",
      "ControlMaster yes",
      "ControlPath ignored",
      "",
    ].join("\n"),
  );
  return config;
}

describe.runIf(process.platform === "win32")("Windows OpenSSH", () => {
  test("the child receives literal arguments and bytes", async ({ onTestFinished }) => {
    const { run } = await fixture(onTestFinished);
    const bytes = Buffer.from([0, 255, 10, 13, 10, 26]);
    const args = [question, remoteCommand, "C:\\my keys\\id"];
    const result = await run(
      process.execPath,
      [
        "-e",
        "process.stdout.write(JSON.stringify(process.argv.slice(1)));process.stdin.pipe(process.stdout)",
        "--",
        ...args,
      ],
      bytes,
    );
    expect(result.code).toBe(0);
    expect(result.out).toEqual(Buffer.concat([Buffer.from(JSON.stringify(args)), bytes]));
  });
  test("the executable answers only on its own pipe with a live token", async ({
    onTestFinished,
  }) => {
    const { run, listen, program } = await fixture(onTestFinished);
    const first = await listen(),
      second = await listen();
    const a = first.begin(),
      b = second.begin();
    const other = createServer();
    try {
      await expect(
        once(other.listen({ path: a.askpass.socket, exclusive: true }), "listening"),
      ).rejects.toBeDefined();
    } finally {
      other.close();
    }
    const call = (binding: Askpass, text = question) =>
      run(program, [text], Buffer.alloc(0), binding);
    const refused = { code: 1, out: Buffer.alloc(0), err: "" };
    expect(await call({ ...a.askpass, socket: b.askpass.socket })).toEqual(refused);
    expect(second.shown).toEqual([]);
    const extra = await run(program, [question, "extra"], Buffer.alloc(0), a.askpass);
    expect(extra.code).toBe(1);
    expect(extra.out.length).toBe(0);
    expect(first.shown).toEqual([]);
    const result = await call(a.askpass);
    expect(result.code).toBe(0);
    expect(result.err).toBe("");
    expect(result.out.equals(Buffer.from(secret + "\n"))).toBe(true);
    expect(first.shown.map((p) => p.text)).toEqual([question]);
    expect(await call(a.askpass, "Cancel me")).toEqual(refused);
    expect(await call(a.askpass)).toEqual(refused);
    expect(await call(b.askpass, "key fingerprint is incomplete")).toEqual(refused);
    expect(second.shown).toEqual([]);
  }, 60000);
  test("native ssh speaks with the computer that the app leads the helper to", async ({
    onTestFinished,
  }) => {
    const { run, env, listen } = await fixture(onTestFinished);
    const { program: ssh } = await checkNativeClient(env, () => ({
      gate: new OpenSshGate(env, spawn, windows),
    }));
    const { server } = await listen();
    const said: Buffer[] = [];
    const way = server.lead((socket) => {
      socket.on("error", () => {});
      socket.once("data", (chunk: Buffer) => {
        said.push(chunk);
        socket.end("SSH-1.0-Old\r\n");
      });
      socket.resume();
    })!;
    onTestFinished(() => way.end());
    const args = sshArguments({ ...entry, host: "127.0.0.1", user: "tester", port: 1 }, undefined, {
      platform: windows,
      lead: way.askpass,
    });
    if (!args.ok) throw new Error(args.message);
    const result = await run(ssh, args.args, Buffer.alloc(0), undefined, way.askpass);
    expect(result.code).toBe(255);
    expect(Buffer.concat(said).toString()).toMatch(/^SSH-2\.0-OpenSSH/);
    expect(result.err).toMatch(/protocol/i);
  }, 60000);
  test("native ssh calls the helper for each person command and never for background", async ({
    onTestFinished,
  }) => {
    const { path, run, env, listen } = await fixture(onTestFinished);
    const { program: ssh } = await checkNativeClient(env, () => ({
      gate: new OpenSshGate(env, spawn, windows),
    }));
    const version = await run(ssh, ["-V"], Buffer.alloc(0));
    const line = (version.err + version.out.toString()).trim();
    console.log("ssh.exe -V", line);
    expect(version.code).toBe(0);
    expect(opensshVersionOk(line, windows)).toBe(true);
    const { begin, shown } = await listen();
    const config = isolatedConfig(path, env);
    const attach = Buffer.from([0, 13, 10, 255, 26, 10]);
    const script = Buffer.from(prefix + "echo '$HOME/space here'\n");
    for (const mode of ["background", "attach", "setup"]) {
      const person = mode !== "background";
      const signIn = person ? begin() : undefined;
      const setup = mode === "setup";
      const args = sshArguments({ ...entry, host: "127.0.0.1", user: "tester" }, undefined, {
        platform: windows,
        person,
        extraArgs: ["-F", config],
        setup: setup ? "direct" : undefined,
      });
      if (!args.ok) throw new Error(args.message);
      const input = setup ? script : attach;
      const result = await run(ssh, args.args, input, signIn?.askpass);
      signIn?.end();
      if (!person) {
        expect(result.code, result.err).toBe(255);
        expect(result.err).toMatch(/Permission denied/i);
        expect(shown).toEqual([]);
      } else {
        expect(result.code, result.err).toBe(0);
        expect(result.out).toEqual(
          Buffer.concat([Buffer.from((setup ? "sh -s" : remoteCommand) + "\n"), input]),
        );
        expect(shown.map((p) => p.kind)).toEqual(setup ? ["password", "password"] : ["password"]);
      }
    }
  }, 90000);

  test("two loopback forwards share the native attach and end independently", async ({
    onTestFinished,
  }) => {
    const { path, env, listen, run } = await fixture(onTestFinished);
    const { shown, server } = await listen();
    const config = isolatedConfig(path, env);
    const counts = join(path, "counts");
    const sockets = new Set<Socket>();
    const servers = [createServer(), createServer()];
    const destinations: Socket[] = [];
    const host = "127.0.0.1";
    const hold = (socket: Socket) => {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
      return socket;
    };
    onTestFinished(async () => {
      for (const socket of sockets) socket.destroy();
      await Promise.all(
        servers.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))),
      );
    });
    const ports = await Promise.all(
      servers.map(async (endpoint, index) => {
        endpoint.on("connection", (socket) => {
          destinations[index] = hold(socket);
          socket.pipe(socket);
        });
        await once(endpoint.listen(0, host), "listening");
        const address = endpoint.address();
        if (!address || typeof address === "string") throw Error("Missing echo port");
        return address.port;
      }),
    );
    Object.assign(env, {
      TEST_FORWARD_COUNTS: counts,
      TEST_PORTS: ports.join(","),
      TEST_ATTACH: createHash("sha256").update(remoteCommand).digest("hex"),
    });
    const { target: links, program } = await checkNativeClient(env, () =>
      sshLinks({
        platform: windows,
        app: { name: "app", version: "1.0.0" },
        env,
        prompts: server,
        extraArgs: ["-F", config],
        log: () => {},
      }),
    );
    const version = await run(program, ["-V"], Buffer.alloc(0));
    console.log("ssh.exe -V", (version.err + version.out.toString()).trim());
    const store = new MachineStore(path, Date.now, windows);
    store.write({ machines: [{ ...entry, host, user: "tester", connectAtStart: false }] });
    const registry = new MachineRegistry({
      store,
      connect: links.connect,
      gate: links.gate,
      describe: links.describe,
    });
    const forwards = new Forwards({
      registry,
      platform: windows,
      commands: links.commands,
      log: () => {},
      changed: () => {},
      open: vi.fn(),
    });
    onTestFinished(() => {
      forwards.close();
      registry.close();
      links.close();
    });
    const connection = registry.target(entry.id)!.connection;
    connection.directory.watch();
    registry.connect(entry.id);
    await vi.waitFor(() => expect(connection.directory.session("fixture")).toBe("present"), {
      timeout: 30000,
    });
    const target = { machine: entry.id, route: registry.list()[0]!.route, session: "fixture" };
    const ids = await Promise.all(
      ports.map((remote) =>
        forwards.request({
          ...target,
          action: "create",
          connection: connection.liveConnection,
          remote,
        }),
      ),
    );
    async function rows() {
      const snapshot = await forwards.request({ ...target, action: "list" });
      if (!snapshot || typeof snapshot === "number") throw Error("No snapshot");
      return snapshot.rows;
    }
    await vi.waitFor(
      async () => expect((await rows()).map((r) => r.state)).toEqual(["open", "open"]),
      { timeout: 5000 },
    );
    const local = (await rows()).map((r) => r.local!);
    for (const port of local) expect(ports).not.toContain(port);
    const clients = local.map((port) => hold(connect(port, host)));
    const ping = () => connection.request("ping", {});
    async function echo(socket: Socket) {
      const bytes = randomBytes(1024);
      const received = Buffer.alloc(bytes.length);
      let offset = 0;
      socket.write(bytes);
      while (offset < bytes.length) {
        const [chunk] = await once(socket, "data", { signal: AbortSignal.timeout(10000) });
        offset += chunk.copy(received, offset);
      }
      expect(received.equals(bytes)).toBe(true);
    }
    expect((await Promise.all([ping(), ...clients.map(echo)]))[0]).toMatchObject({
      outcome: "result",
    });
    const held = destinations[0]!;
    held.unpipe();
    held.resume();
    const arrived = once(held, "data");
    clients[0]!.write(randomBytes(8192));
    await arrived;
    const firstClosed = [held, clients[0]!].map(
      (s) => new Promise<void>((resolve) => s.once("close", resolve)),
    );
    await forwards.request({ ...target, action: "close", id: ids[0] });
    await Promise.all(firstClosed);
    await echo(clients[1]!);
    expect(await ping()).toMatchObject({ outcome: "result" });
    const secondClosed = [clients[1]!, destinations[1]!].map(
      (s) => new Promise<void>((resolve) => s.once("close", resolve)),
    );
    clients[1]!.write(randomBytes(8192));
    expect(await ping()).toMatchObject({ outcome: "failure" });
    await Promise.all(secondClosed);
    expect((await rows())[0]?.state).toBe("waiting");
    for (const port of local) {
      const probe = createServer();
      try {
        await once(probe.listen({ port, host, exclusive: true }), "listening");
      } finally {
        probe.close();
      }
    }
    await vi.waitFor(
      () => expect(connection.state).toMatchObject({ state: "needs-person", reason: "auth" }),
      { timeout: 30000 },
    );
    expect(readFileSync(counts, "utf8")).toBe("AE");
    expect(shown.map((p) => p.kind)).toEqual(["password"]);
  }, 90000);
});
