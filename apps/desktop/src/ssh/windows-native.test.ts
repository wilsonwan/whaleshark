import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { copyFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test, vi } from "vite-plus/test";
import { platformFor } from "../platform";
import { prefix } from "../setup/run";
import { AskpassServer, type Prompt } from "./askpass-server";
import { remoteCommand, sshArguments, sshSpawnOptions, type Askpass } from "./command";
import { OpenSshGate, opensshVersionOk } from "./openssh";
import { entry, temporaryFolder } from "./test-support";

const windows = platformFor("win32");
const question = '-some spaces & % " ^ trailing\\';
const secret = randomBytes(32).toString("hex");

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
  async function run(command: string, args: string[], input: Buffer, askpass?: Askpass) {
    const child = spawn(command, args, {
      ...sshSpawnOptions(env, askpass, windows),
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
    return { begin, shown };
  }
  return { path, env, run, listen, program };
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
  test("native ssh calls the helper for each person command and never for background", async ({
    onTestFinished,
  }) => {
    const { path, run, env, listen } = await fixture(onTestFinished);
    const ssh = join(env.SystemRoot, "System32", "OpenSSH", "ssh.exe");
    expect(await new OpenSshGate(env, spawn, windows).current()).toEqual({
      ok: true,
      program: ssh,
    });
    const version = await run(ssh, ["-V"], Buffer.alloc(0));
    const line = (version.err + version.out.toString()).trim();
    console.log("ssh.exe -V", line);
    expect(version.code).toBe(0);
    expect(opensshVersionOk(line, windows)).toBe(true);
    const { begin, shown } = await listen();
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
});
