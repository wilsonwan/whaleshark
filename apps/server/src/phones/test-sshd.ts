import { accessLifetimeMs } from "@whaleshark/protocol";
import { systemSessionClock, type SessionClock } from "../timeline.ts";
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:net";
import { userInfo } from "node:os";
import { join } from "node:path";
import { ClientConnection, type KnownEvent } from "@whaleshark/protocol";
import { expect } from "vite-plus/test";
import { entryPath } from "../paths.ts";
import { isolatedEnvironment, withTimeout } from "../test-support.ts";
import type { PhonesOptions } from "./phones.ts";
import { phoneProgram } from "./program.ts";
import { systemSsh } from "./ssh.ts";

export const sshdPath = ["/usr/sbin/sshd", "/usr/bin/sshd"].find((path) => existsSync(path));

/** From version 9.8 OpenSSH takes no connection for a while from who often does not sign in. */
export function withoutPenalties(): boolean {
  const said = spawnSync("ssh", ["-V"], { encoding: "utf8" }).stderr ?? "";
  const [, major, minor] = /^OpenSSH_(\d+)\.(\d+)/.exec(said) ?? [];
  return !(Number(major) > 9 || (Number(major) === 9 && Number(minor) >= 8));
}

/** The command the Android app runs to reach the server. */
export const attachCommand =
  `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; ` +
  `d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then ` +
  `exec "$d/node" "$d/lib/main.js" attach; ` +
  `else echo "WHALESHARK-ATTACH 1 not-installed"; fi'`;

/** For the `phones` test setup: the keys in the server's `HOME`, and only a loopback address. */
export function loopbackPhones(parts: {
  home: string;
  dataDir: string;
}): Pick<PhonesOptions, "home" | "program" | "ssh" | "user"> {
  const { home, dataDir } = parts;
  if (home === userInfo().homedir) throw new Error("A test must not use the real home folder");
  return {
    home,
    user: userInfo().username,
    program: () =>
      phoneProgram({ entry: entryPath, node: process.execPath, dataDir, home, env: process.env }),
    ssh: {
      ...systemSsh,
      find: (port, signal) => systemSsh.find(port ?? sshPortOfTest(), signal),
      reachable: async (port, signal) => {
        const keys = await systemSsh.scan({ host: "127.0.0.1", port }, signal);
        return keys === "missing" ? [] : [{ address: "127.0.0.1", port, keys, tailnet: false }];
      },
    },
  };
}

/** How long a code or a request for access lives at a server of a test. */
export const lifetimeVariable = "WHALESHARK_TEST_LIFETIME_MS";

export function clockOfTest(): SessionClock {
  const lifetime = Number(process.env[lifetimeVariable]);
  return {
    ...systemSessionClock,
    setTimeout: (callback, ms) =>
      systemSessionClock.setTimeout(callback, lifetime && ms === accessLifetimeMs ? lifetime : ms),
  };
}

/** Names the port of a test's SSH server to a server that looks for one by itself. */
export const sshPortVariable = "WHALESHARK_TEST_SSH_PORT";

function sshPortOfTest(): number | undefined {
  const port = Number(process.env[sshPortVariable]);
  return port > 0 ? port : undefined;
}

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(typeof address === "object" && address ? address.port : 0));
    });
  });

/** A real OpenSSH server without root, which gives its sessions `home` as their home folder. */
export class TestSshd {
  readonly port: number;
  readonly hostKey: string;
  readonly #child: ChildProcess;

  private constructor(port: number, hostKey: string, child: ChildProcess) {
    this.port = port;
    this.hostKey = hostKey;
    this.#child = child;
  }

  static async start(
    root: string,
    home: string,
    settings: string[] = [],
    port?: number,
    penalties = "no",
  ): Promise<TestSshd> {
    const folder = join(root, `sshd-${randomBytes(4).toString("hex")}`);
    mkdirSync(folder);
    const key = join(folder, "host_key");
    execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", key]);
    port ??= await freePort();
    const config = join(folder, "sshd_config");
    const write = (more: string[]) =>
      writeFileSync(
        config,
        [
          ...settings,
          ...more,
          `Port ${port}`,
          "ListenAddress 127.0.0.1",
          `HostKey ${key}`,
          `PidFile ${join(folder, "pid")}`,
          `AuthorizedKeysFile ${join(home, ".ssh/authorized_keys")}`,
          `SetEnv HOME=${home} NODE_COMPILE_CACHE=${isolatedEnvironment().NODE_COMPILE_CACHE}`,
          "PermitUserRC no",
          "UsePAM no",
          // The folders above a test's home are writable for everyone, as /tmp is.
          "StrictModes no",
          "PasswordAuthentication no",
          "KbdInteractiveAuthentication no",
          "AllowTcpForwarding yes",
          "AllowAgentForwarding yes",
          "X11Forwarding yes",
          "MaxStartups 100:100:100",
          "Subsystem sftp internal-sftp",
        ].join("\n") + "\n",
      );
    try {
      write([`PerSourcePenalties ${penalties}`]);
      execFileSync(sshdPath!, ["-t", "-f", config], { stdio: "ignore" });
    } catch {
      write([]);
    }
    const child = spawn(sshdPath!, ["-D", "-e", "-f", config], {
      env: { PATH: process.env.PATH },
      stdio: ["ignore", "ignore", "pipe"],
    });
    let log = "";
    const listening = new Promise<void>((resolve, reject) => {
      child.stderr?.setEncoding("utf8").on("data", (text: string) => {
        log += text;
        if (log.includes("Server listening on")) resolve();
      });
      child.once("exit", () => reject(new Error(`sshd ended:\n${log}`)));
    });
    await withTimeout(listening, 10_000, "sshd to listen");
    const [type, encoded] = readFileSync(`${key}.pub`, "utf8").split(" ");
    return new TestSshd(port, `${type} ${encoded}`, child);
  }

  stop(): void {
    this.#child.kill("SIGKILL");
  }

  /** Stops it, and waits until its port is free. */
  async end(): Promise<void> {
    const ended = once(this.#child, "exit");
    this.stop();
    await ended;
  }
}

function field(...parts: (string | Uint8Array)[]): Buffer {
  return Buffer.concat(
    parts.flatMap((part) => {
      const bytes = Buffer.from(part as Uint8Array);
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      return [length, bytes];
    }),
  );
}

export function publicHalf(seed: Uint8Array): Buffer {
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]);
  const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return Buffer.from(createPublicKey(key).export({ format: "jwk" }).x!, "base64url");
}

/** The private key file that `ssh -i` reads, as OpenSSH's PROTOCOL.key describes it. */
function privateKeyFile(seed: Uint8Array): string {
  const pub = publicHalf(seed);
  const check = Buffer.from("0102030401020304", "hex");
  const secret = Buffer.concat([check, field("ssh-ed25519", pub, Buffer.concat([seed, pub]), "")]);
  const padding = Buffer.from(
    Array.from({ length: (8 - (secret.length % 8)) % 8 }, (_, i) => i + 1),
  );
  const count = Buffer.from("00000001", "hex");
  const body = Buffer.concat([
    Buffer.from("openssh-key-v1\0"),
    field("none", "none", ""),
    count,
    field(field("ssh-ed25519", pub), Buffer.concat([secret, padding])),
  ]).toString("base64");
  const name = "OPENSSH PRIVATE KEY";
  return `-----BEGIN ${name}-----\n${body.match(/.{1,70}/g)!.join("\n")}\n-----END ${name}-----\n`;
}

export interface SshResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

/** What a phone, or an attacker with its key, does with one private key over the real `ssh`. */
export class KeyHolder {
  readonly publicKey: Buffer;
  readonly #options: string[];
  readonly #children = new Set<ChildProcess>();
  readonly #port: number;
  readonly #target: string;

  constructor(
    folder: string,
    server: { port: number; hostKey: string; host?: string; user?: string },
    seed: Uint8Array = randomBytes(32),
  ) {
    this.publicKey = publicHalf(seed);
    this.#port = server.port;
    const { host = "127.0.0.1", user = userInfo().username } = server;
    this.#target = `${user}@${host}`;
    const name = join(folder, `key-${randomBytes(6).toString("hex")}`);
    writeFileSync(name, privateKeyFile(seed), { mode: 0o600 });
    writeFileSync(`${name}.known`, `[${host}]:${server.port} ${server.hostKey}\n`);
    this.#options = [
      "BatchMode=yes",
      "ControlPath=none",
      "GlobalKnownHostsFile=none",
      "IdentitiesOnly=yes",
      "IdentityAgent=none",
      `IdentityFile=${name}`,
      "StrictHostKeyChecking=yes",
      `UserKnownHostsFile=${name}.known`,
    ].flatMap((option) => ["-o", option]);
  }

  /** The key as `authorized_keys` holds it. */
  get sshKey(): string {
    return field("ssh-ed25519", this.publicKey).toString("base64");
  }

  /** The arguments that `ssh`, `scp` and `sftp` share. */
  get options(): string[] {
    return ["-F", "none", ...this.#options];
  }

  spawn(args: readonly string[], command?: string, program = "ssh"): ChildProcess {
    const target = [
      "-p",
      String(this.#port),
      this.#target,
      ...(command === undefined ? [] : [command]),
    ];
    // `ssh` takes the first value of an option, so these arguments win over the shared ones.
    const all =
      program === "ssh" ? [...args, ...this.options, ...target] : [...this.options, ...args];
    const child = spawn(program, all, { stdio: ["pipe", "pipe", "pipe"] });
    this.#children.add(child);
    child.stdin?.on("error", () => {});
    child.once("close", () => this.#children.delete(child));
    return child;
  }

  async run(
    command: string | undefined,
    {
      input = "",
      args = [],
      program = "ssh",
    }: { input?: string | Buffer; args?: string[]; program?: string } = {},
  ): Promise<SshResult> {
    const child = this.spawn(args, command, program);
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr?.on("data", (chunk: Buffer) => err.push(chunk));
    child.stdin?.end(input);
    const code = await withTimeout(
      new Promise<number | null>((resolve) => child.once("close", resolve)),
      20_000,
      `${program} to end`,
    );
    return {
      code,
      stdout: Buffer.concat(out).toString("latin1"),
      stderr: Buffer.concat(err).toString("latin1"),
    };
  }

  /** Runs the pairing command and gives each status as it comes. */
  ask(key: Uint8Array, name: string): PairingAsk {
    return new PairingAsk(
      this.spawn([], "pair"),
      `${JSON.stringify({ key: Buffer.from(key).toString("base64"), name })}\n`,
    );
  }

  /** Opens a connection that runs nothing, and gives the arguments that run a command over it. */
  async open(socket: string): Promise<string[]> {
    const shared = ["-S", socket];
    this.spawn([...shared, "-M", "-N"]);
    const check = () => this.run(undefined, { args: [...shared, "-O", "check"] });
    await expect.poll(async () => (await check()).code, { timeout: 15_000 }).toBe(0);
    return shared;
  }

  /** Connects to the server's protocol as the Android app does. */
  async attach(args: readonly string[] = []): Promise<AttachedPhone> {
    const phone = new AttachedPhone(this.spawn(args, attachCommand));
    await withTimeout(phone.ready, 15_000, "the phone to connect");
    return phone;
  }

  close(): void {
    for (const child of this.#children) child.kill("SIGKILL");
  }
}

export class PairingAsk {
  readonly statuses: string[] = [];
  readonly ended: Promise<number | null>;
  readonly #child: ChildProcess;
  #text = "";
  #errors = "";
  #check = () => {};

  constructor(child: ChildProcess, line: string) {
    this.#child = child;
    child.stdin?.write(line);
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (this.#errors += chunk));
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      this.#text += chunk;
      this.statuses.splice(0, Infinity, ...this.#text.split("\n").slice(0, -1));
      this.#check();
    });
    this.ended = new Promise((resolve) => child.once("close", resolve));
  }

  async status(name: string): Promise<void> {
    const seen = new Promise<void>((resolve) => {
      this.#check = () => {
        if (this.statuses.includes(`WHALESHARK-PAIR 1 ${name}`)) resolve();
      };
      this.#check();
    });
    await withTimeout(seen, 15_000, `the status ${name}`).catch((error: unknown) => {
      throw new Error(`${String(error)}\n${this.#text}${this.#errors}`);
    });
  }

  leave(): void {
    this.#child.stdin?.end();
  }
}

export class AttachedPhone {
  readonly client: ClientConnection;
  readonly ready: Promise<void>;
  readonly ended: Promise<void>;
  readonly events: KnownEvent[] = [];

  constructor(child: ChildProcess) {
    this.ended = new Promise((resolve) => child.once("close", () => resolve()));
    this.client = new ClientConnection({
      app: { name: "whaleshark-android", version: "1.0.0" },
      write: (bytes) => child.stdin?.write(bytes),
      close: () => child.stdin?.end(),
      onEvent: (event) => this.events.push(event),
      onEnd: () => {},
    });
    let errors = "";
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => (errors += chunk));
    this.ready = new Promise((resolve, reject) => {
      let status: Buffer | undefined = Buffer.alloc(0);
      child.stdout?.on("data", (chunk: Buffer) => {
        if (!status) return this.client.receive(chunk);
        status = Buffer.concat([status, chunk]);
        const end = status.indexOf(0x0a);
        if (end < 0) return;
        const [line, rest] = [status.toString("utf8", 0, end), status.subarray(end + 1)];
        status = undefined;
        if (line !== "WHALESHARK-ATTACH 1 ok") return reject(new Error(line));
        this.client.ready.then(() => resolve(), reject);
        this.client.open();
        this.client.receive(rest);
      });
      child.once("close", () => {
        this.client.streamClosed();
        reject(new Error(`ssh ended: ${errors}`));
      });
    });
    this.ready.catch(() => {});
  }
}

/** Installs, in a home folder, a server program that runs a Node script on a data folder. */
export function installProgram(home: string, script: string, dataDir: string): void {
  const current = join(home, ".local/share/whaleshark/server/current");
  mkdirSync(join(current, "lib"), { recursive: true });
  writeFileSync(join(current, "lib/main.js"), "");
  const node = join(current, "node");
  writeFileSync(
    node,
    `#!/bin/sh\nshift\nexec '${process.execPath}' '${script}' "$@" --data-dir '${dataDir}'\n`,
  );
  chmodSync(node, 0o755);
}
