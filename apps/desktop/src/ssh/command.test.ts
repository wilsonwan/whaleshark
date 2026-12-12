import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test, vi } from "vite-plus/test";
import { endsWithApp, forcedOptions, remoteCommand, sshArguments, sshEnvironment } from "./command";
import { entry, helper, temporaryFolder } from "./test-support";

const control = "/run/user/1000/whaleshark-app/0123456789ab.ctl";

const issueCommand = `sh -c 'p="\${XDG_DATA_HOME:-}"; case "$p" in /*) ;; *) p="$HOME/.local/share";; esac; d="$p/whaleshark/server/current"; if [ -x "$d/node" ]; then exec "$d/node" "$d/lib/main.js" attach; else echo "WHALESHARK-ATTACH 1 not-installed"; fi'`;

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
  test("hold the forced options in order, then the host and the fixed remote command", () => {
    expect(sshArguments(entry, control)).toEqual({
      ok: true,
      args: [...forced, "--", "build.example.test", issueCommand],
    });
    expect(forcedOptions(control)).toEqual(forced);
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

  test("pass an IPv6 address without its brackets, which ssh cannot resolve", () => {
    const result = sshArguments({ ...entry, host: "[fd00::1]" }, control) as { args: string[] };
    expect(result.args.slice(-3, -1)).toEqual(["--", "fd00::1"]);
  });

  test("put test-only arguments before everything else", () => {
    const result = sshArguments(entry, control, { extraArgs: ["-F", "/tmp/config"] });
    expect(result).toMatchObject({ ok: true });
    expect((result as { args: string[] }).args.slice(0, 4)).toEqual([
      "-F",
      "/tmp/config",
      "-o",
      "BatchMode=yes",
    ]);
  });

  test("hold nothing from the entry in the remote command", () => {
    const tricky = {
      ...entry,
      host: "a.b",
      user: "u",
      port: 1,
      identityFile: "/k",
      name: "'; rm -rf ~; '",
    };
    const result = sshArguments(tricky, control) as { args: string[] };
    expect(result.args.at(-1)).toBe(issueCommand);
    expect(remoteCommand).toBe(issueCommand);
    for (const part of ["a.b", "'; rm", "/k"]) expect(result.args.at(-1)).not.toContain(part);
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

describe("the environment of ssh", () => {
  test("never lets ssh ask: SSH_ASKPASS_REQUIRE=never, no SSH_ASKPASS or DISPLAY", () => {
    const given = {
      SSH_ASKPASS: "/x",
      DISPLAY: ":0",
      SSH_ASKPASS_REQUIRE: "force",
      SSH_AUTH_SOCK: "/agent",
      PATH: "/bin",
    };
    expect(sshEnvironment(given)).toEqual({
      SSH_ASKPASS_REQUIRE: "never",
      SSH_AUTH_SOCK: "/agent",
      PATH: "/bin",
    });
    expect(given.SSH_ASKPASS).toBe("/x");
  });
});

describe("the program that becomes ssh", () => {
  test.each([
    ["is there", "exit 0", ["setpriv", "--pdeathsig", "KILL", "--"]],
    ["does not know the option", "exit 1", []],
  ])("when setpriv %s", async (_case, script, expected) => {
    const { path, remove } = await temporaryFolder();
    try {
      writeFileSync(join(path, "setpriv"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
      expect(await endsWithApp({ PATH: path })).toEqual(expected);
    } finally {
      await remove();
    }
  });

  test("is none when setpriv is missing", async () => {
    const { path, remove } = await temporaryFolder();
    try {
      mkdirSync(join(path, "empty"));
      expect(await endsWithApp({ PATH: join(path, "empty") })).toEqual([]);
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
  }, 30_000);
});
