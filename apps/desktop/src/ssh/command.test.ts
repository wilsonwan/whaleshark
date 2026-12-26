import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, onTestFinished, test, vi } from "vite-plus/test";
import {
  endsWithApp,
  forcedOptions,
  optionPath,
  remoteCommand,
  sshArguments,
  sshEnvironment,
} from "./command";
import { platformFor } from "../platform";
import { entry, helper, temporaryFolder } from "./test-support";

vi.setConfig({ testTimeout: 30_000 });

const control = "/run/user/1000/whaleshark-app/0123456789ab.ctl";

const issueCommand = `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then "$d/node" "$d/lib/main.js" attach --wait; code=$?; [ "$code" = 2 ] || exit "$code"; exec "$d/node" "$d/lib/main.js" attach; else echo "WHALESHARK-ATTACH 1 not-installed"; cat >/dev/null; fi'`;

const forced = [
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "ConnectTimeout=15",
  "-o",
  "ServerAliveInterval=15",
  "-o",
  "ServerAliveCountMax=3",
  "-o",
  "RequestTTY=no",
  "-T",
  "-o",
  "EscapeChar=none",
  "-o",
  "ForwardAgent=no",
  "-o",
  "ForwardX11=no",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "PermitLocalCommand=no",
  "-o",
  "ControlMaster=yes",
  "-o",
  "ControlPersist=no",
  "-o",
  `ControlPath=${control}`,
  "-o",
  "LogLevel=INFO",
];

describe("the ssh arguments", () => {
  test("lead to another address with the person's own settings for the host", () => {
    const result = sshArguments(
      { ...entry, host: "build", user: "sam", port: 2200, identityFile: "/keys/build" },
      control,
      { way: { address: "192.168.1.5", port: 22 } },
    );
    if (!result.ok) throw new Error(result.message);
    const { args } = result;
    expect(args.slice(0, 6)).toEqual([
      "-o",
      "HostName=192.168.1.5",
      "-o",
      "ProxyCommand=none",
      "-o",
      "ProxyJump=none",
    ]);
    const after = (option: string) => args[args.indexOf(option) + 1];
    expect(after("-p")).toBe("22");
    expect(after("-l")).toBe("sam");
    expect(after("-i")).toBe("/keys/build");
    expect(after("--")).toBe("build");
  });

  test("hold the forced options in order, then the host and the fixed remote command", () => {
    expect(sshArguments(entry, control)).toEqual({
      ok: true,
      args: [...forced, "--", "build.example.test", issueCommand],
    });
    expect(forcedOptions(control)).toEqual(forced);
  });

  test("a connection from the list takes only its host keys, before any other option", () => {
    const trust = { knownHosts: "/data/ssh/known-1", alias: "whaleshark-1" };
    const pinned = sshArguments(entry, control, { trust, extraArgs: ["-F", "/test"] });
    if (!pinned.ok) throw new Error(pinned.message);
    expect(pinned.args.slice(0, 2)).toEqual(["-F", "/test"]);
    const options = pinned.args.slice(2, pinned.args.indexOf("BatchMode=yes"));
    expect(options.filter((one) => one !== "-o")).toEqual([
      "StrictHostKeyChecking=yes",
      'UserKnownHostsFile="/data/ssh/known-1"',
      "GlobalKnownHostsFile=none",
      "KnownHostsCommand=none",
      "HostKeyAlias=whaleshark-1",
      "CheckHostIP=no",
      "NoHostAuthenticationForLocalhost=no",
      "UpdateHostKeys=no",
      "VerifyHostKeyDNS=no",
    ]);
  });

  test("the app's own key is used alone, without the person's configuration", () => {
    const trust = { knownHosts: "/k", alias: "a", identity: "/data/ssh/id_ed25519" };
    const own = sshArguments(entry, control, {
      trust,
      extraArgs: ["-F", "/test"],
      command: "true",
    });
    if (!own.ok) throw new Error(own.message);
    expect(own.args.slice(0, 2)).toEqual(["-F", "none"]);
    expect(own.args).not.toContain("/test");
    expect(own.args).toEqual(
      expect.arrayContaining([
        'IdentityFile="/data/ssh/id_ed25519"',
        "IdentitiesOnly=yes",
        "IdentityAgent=none",
      ]),
    );
    expect(own.args.at(-1)).toBe("true");
  });

  test("a path in an option is quoted, with slashes that ssh on Windows reads", () => {
    expect(optionPath("/home/a b/100%/x")).toBe('"/home/a b/100%%/x"');
    expect(optionPath("C:\\Users\\Ada L\\known", platformFor("win32"))).toBe(
      '"C:/Users/Ada L/known"',
    );
  });

  test("put -p, -l and -i after the forced options, with ~/ expanded", () => {
    const full = { ...entry, port: 2222, user: "alice", identityFile: "~/keys/id" };
    expect(sshArguments(full, control, { home: "/home/u" })).toEqual({
      ok: true,
      args: [
        ...forced,
        "-p",
        "2222",
        "-l",
        "alice",
        "-i",
        "/home/u/keys/id",
        "--",
        "build.example.test",
        issueCommand,
      ],
    });
    const absolute = sshArguments({ ...entry, identityFile: "/k/id" }, control);
    expect(absolute).toMatchObject({ args: expect.arrayContaining(["-i", "/k/id"]) });
  });

  test("never pass a host that starts with - or a value with a control character", () => {
    for (const change of [
      { host: "-oProxyCommand=touch /tmp/x" },
      { host: "a\nb" },
      { user: "-x" },
      { user: "a\nb" },
      { identityFile: "/k\nx" },
      { identityFile: "-k" },
      { port: 0 },
      { name: "a\u0000" },
    ]) {
      expect(sshArguments({ ...entry, ...change }, control)).toMatchObject({ ok: false });
    }
  });

  test("escape % in the control path, which ssh would read as a token", () => {
    const result = sshArguments(entry, "/run/u%d/a.ctl") as { args: string[] };
    expect(result.args).toContain("ControlPath=/run/u%%d/a.ctl");
  });
});

describe("the program that becomes ssh", () => {
  test.each([
    ["is there", "exit 0", ["setpriv", "--pdeathsig", "KILL", "--"]],
    ["is missing", "", []],
    ["does not know the option", "exit 1", []],
  ])("when setpriv %s", async (_case, script, expected) => {
    const { path, remove } = await temporaryFolder();
    try {
      if (script) writeFileSync(join(path, "setpriv"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      expect(await endsWithApp({ PATH: path })).toEqual(expected);
    } finally {
      await remove();
    }
  });
});

test("a person attempt changes only the login options and replaces inherited askpass bindings", () => {
  const askpass = { program: "/test/askpass", socket: "/test/askpass.sock", token: "a".repeat(64) };
  const given = {
    SSH_ASKPASS: "old",
    SSH_ASKPASS_REQUIRE: "prefer",
    SSH_ASKPASS_PROMPT: "none",
    DISPLAY: ":0",
    WAYLAND_DISPLAY: "wayland-0",
    SSH_AUTH_SOCK: "dummy",
    WHALESHARK_ASKPASS_SOCKET: "old",
    WHALESHARK_ASKPASS_TOKEN: "old",
  };
  expect(sshEnvironment(given, askpass)).toEqual({
    SSH_ASKPASS: askpass.program,
    SSH_ASKPASS_REQUIRE: "force",
    WAYLAND_DISPLAY: "wayland-0",
    SSH_AUTH_SOCK: "dummy",
    WHALESHARK_ASKPASS_SOCKET: askpass.socket,
    WHALESHARK_ASKPASS_TOKEN: askpass.token,
  });
  expect(sshEnvironment(given)).toEqual({ SSH_ASKPASS_REQUIRE: "never", SSH_AUTH_SOCK: "dummy" });
  expect(given.SSH_ASKPASS_PROMPT).toBe("none");
  expect(
    sshArguments({ ...entry, user: "dev", port: 2200, identityFile: "/key" }, control, {
      person: true,
    }),
  ).toEqual({
    ok: true,
    args: [
      "-o",
      "BatchMode=no",
      "-o",
      "StrictHostKeyChecking=ask",
      "-o",
      "NumberOfPasswordPrompts=3",
      ...forced.slice(4),
      "-p",
      "2200",
      "-l",
      "dev",
      "-i",
      "/key",
      "--",
      entry.host,
      remoteCommand,
    ],
  });
});

describe("the standalone askpass helper", () => {
  const run = async (env: NodeJS.ProcessEnv, prompt = "Password:") => {
    const child = spawn(process.execPath, [helper, prompt], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (data) => (stdout += String(data)));
    child.stderr.on("data", (data) => (stderr += String(data)));
    const [code] = await once(child, "close");
    return { stdout, stderr, code };
  };
  test("requires the private environment, a safe socket path and a single bounded question", async () => {
    const { path, remove } = await temporaryFolder();
    const socket = join(path, "sock");
    const long = socket.padEnd(91, "s");
    const accepted = vi.fn();
    const listeners = [socket, long].map((address) =>
      createServer((peer) => {
        accepted();
        peer.on("error", () => {});
        peer.once("data", () => peer.end('{"answer":""}\n'));
      }).listen(address),
    );
    try {
      await Promise.all(listeners.map((listener) => once(listener, "listening")));
      const token = randomBytes(32).toString("hex");
      const env = {
        HOME: path,
        WHALESHARK_ASKPASS_TOKEN: token,
        WHALESHARK_ASKPASS_SOCKET: socket,
      };
      for (const invalid of [
        { HOME: path },
        { ...env, WHALESHARK_ASKPASS_TOKEN: "A".repeat(64) },
        { ...env, WHALESHARK_ASKPASS_SOCKET: "relative" },
        { ...env, WHALESHARK_ASKPASS_SOCKET: long },
        { ...env, SSH_ASKPASS_PROMPT: "maybe" },
      ])
        expect(await run(invalid)).toEqual({ code: 1, stdout: "", stderr: "" });
      expect(accepted).not.toHaveBeenCalled();
    } finally {
      for (const listener of listeners) listener.close();
      await remove();
    }
  });

  test("writes only a valid answer, and otherwise fails closed", async () => {
    const { path, remove } = await temporaryFolder();
    const socket = join(path, "s").padEnd(90, "s");
    const token = randomBytes(32).toString("hex");
    const env = { HOME: path, WHALESHARK_ASKPASS_TOKEN: token, WHALESHARK_ASKPASS_SOCKET: socket };
    const requests: string[] = [];
    let reply: string | Buffer = "";
    const listener = createServer((peer) => {
      let line = "";
      peer.on("error", () => {});
      peer.setEncoding("utf8").on("data", (chunk) => {
        line += chunk;
        if (!line.endsWith("\n")) return;
        requests.push(line);
        peer.end(reply);
      });
    });
    listener.listen(socket);
    await once(listener, "listening");
    try {
      const ok = (answer: string) => JSON.stringify({ answer }) + "\n";
      const value = "é".repeat(511);
      reply = ok(value).padStart(4096 - 511, " ");
      expect(Buffer.byteLength(reply)).toBe(4096);
      expect(await run(env, "x".repeat(4096))).toEqual({
        code: 0,
        stdout: value + "\n",
        stderr: "",
      });
      expect(requests[0] === JSON.stringify({ token, prompt: "x".repeat(4096) }) + "\n").toBe(true);
      reply = ok("");
      const overhead = Buffer.byteLength(JSON.stringify({ token, prompt: "" }) + "\n");
      const exact = '"'.repeat(4096 - overhead) + "x".repeat(overhead);
      expect(await run(env, exact)).toEqual({ code: 0, stdout: "\n", stderr: "" });
      expect(Buffer.byteLength(requests[1])).toBe(8192);
      const failure = { code: 1, stdout: "", stderr: "" };
      for (const prompt of ["", "é".repeat(2048) + "x", exact.slice(0, -1) + '"'])
        expect(await run(env, prompt)).toEqual(failure);
      expect(requests.length).toBe(2);
      for (const bad of [
        "",
        "bad\n",
        Buffer.concat([Buffer.from('{"answer":"'), Buffer.from([0xff]), Buffer.from('"}\n')]),
        '{"cancel":true}\n',
        '{"answer":"x","cancel":true}\n',
        '{"answer":1}\n',
        ok("a") + ok("b"),
        ok("x").trim(),
        ok(value + "x"),
        ok("a\rb"),
        ok("\n"),
        ok("\0"),
        ok("x").padStart(4097, " "),
        "x".repeat(4096),
      ]) {
        reply = bad;
        expect(await run(env)).toEqual(failure);
      }
    } finally {
      listener.close();
      await remove();
    }
  });
});

test.each([0, 2, 4])(
  "SSH waits for startup and retries only an unsupported option (exit %i)",
  async (exit) => {
    const { path, remove } = await temporaryFolder();
    onTestFinished(remove);
    const current = join(path, "whaleshark/server/current");
    mkdirSync(current, { recursive: true });
    writeFileSync(
      join(current, "node"),
      `#!/bin/sh
echo "$2 $3"
if [ "$3" = --wait ]; then exit ${exit}; fi
`,
      { mode: 0o755 },
    );
    const run = spawnSync("sh", ["-c", remoteCommand], {
      env: { ...process.env, XDG_DATA_HOME: path },
      encoding: "utf8",
    });
    expect(run.stdout.trim()).toBe(exit === 2 ? "attach --wait\nattach" : "attach --wait");
    expect(run.status).toBe(exit === 2 ? 0 : exit);
  },
);
