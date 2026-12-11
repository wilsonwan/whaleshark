import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vite-plus/test";
import { endsWithApp, forcedOptions, remoteCommand, sshArguments, sshEnvironment } from "./command";
import { entry, temporaryFolder } from "./test-support";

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
