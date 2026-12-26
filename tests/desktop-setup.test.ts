import { Setup, type Progress } from "../apps/desktop/src/setup/actions";
import { preamble, encodeMessage, protocolMajor } from "../packages/protocol/src/index";
import { carriedRelease } from "../apps/desktop/src/carried-server";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { makeBundle } from "../apps/server/src/bundle/test-bundle";
import { packRelease } from "../scripts/server-tarball";
import {
  serverReleaseFileName,
  serverReleaseUrl,
  programDir,
  type ServerRelease,
} from "../packages/server-release/src/release";
import { AskpassServer, type Prompt } from "../apps/desktop/src/ssh/askpass-server";
import { sshLinks } from "../apps/desktop/src/ssh/link";
import {
  setStandIn,
  standInCalls,
  writeStandInSsh,
  type StandInScript,
} from "../apps/desktop/src/ssh/stand-in";
import {
  entry,
  helper,
  processesWith,
  temporaryFolder,
  trackedSpawn,
  until,
} from "../apps/desktop/src/ssh/test-support";
import {
  probeScript,
  scripts,
  rollbackScript,
  updateCodes,
} from "../apps/desktop/src/setup/scripts";
import { parseProbe, localVersions } from "../apps/desktop/src/setup/probe";
import { runRemote, localRollback, type Step, type RemoteRun } from "../apps/desktop/src/setup/run";
import { rollbackResult } from "../apps/desktop/src/setup/rollback";
import { ServerConnection } from "../apps/desktop/src/server-connection";
import { MachineRegistry } from "../apps/desktop/src/ssh/machines";
import { MachineStore } from "../apps/desktop/src/ssh/store";

vi.setConfig({ testTimeout: 30000 });
const version = "1.2.3+build";
const run = "012345abcdef";
const sha = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
const missingLibrary =
  "./node: error while loading shared libraries: libatomic.so.1: cannot open shared object file";
const fakeNode = `#!/bin/sh
if [ "$*" = --version ]; then
  [ -z "$NODE_BROKEN" ] || { echo "${missingLibrary}" >&2; exit 127; }
  exit 0
fi
printf '%s\\n' "$*" >> "$HOME/calls"
case "$*" in
  "lib/main.js install")
    mkdir -p "$PROGRAM/$VERSION/lib"
    cp node "$PROGRAM/$VERSION/node"
    cp lib/main.js "$PROGRAM/$VERSION/lib/main.js"
    ln -sfn "$VERSION" "$PROGRAM/current"
    echo 'Service: started'
    echo 'Lingering is off' >&2
    exit "\${INSTALL_EXIT:-0}" ;;
  *"lib/main.js rollback --dry-run --json")
    [ -z "$NODE_OPTIONS$ELECTRON_RUN_AS_NODE" ] || exit 2
    printf '%s\\n' "$PREVIEW" ;;
  *"lib/main.js rollback --json") printf '%s\\n' "$RESULT" ;;
  *"lib/main.js attach") exit 2 ;;
  *) exit 92 ;;
esac
exit "\${ROLLBACK_EXIT:-0}"`;

async function fixture(bundleVersion = version) {
  const { path: root, remove } = await temporaryFolder();
  const home = join(root, "home ' $(oops)");
  const bin = writeStandInSsh(join(root, "bin"));
  const env: Record<string, string> = {
    HOME: home,
    XDG_DATA_HOME: join(home, "data"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_RUNTIME_DIR: join(root, "r"),
    PATH: bin,
    TMPDIR: root,
    VERSION: bundleVersion,
    WHALESHARK_TERMINAL_HOST: "detached",
  };
  for (const folder of [home, env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.XDG_RUNTIME_DIR])
    mkdirSync(folder!, { mode: 0o700, recursive: true });
  const program = programDir({ home, env });
  env.PROGRAM = program;
  for (const name of "sh id stat dirname tail cat ln cp date mkdir mv rmdir rm head tar gzip sha256sum readlink".split(
    " ",
  )) {
    const file = "/usr/bin/" + name;
    if (!existsSync(file)) throw new Error("Setup tests need " + file);
    symlinkSync(file, join(bin, name));
  }
  const stub = (name: string, body: string) =>
    writeFileSync(join(bin, name), "#!/bin/sh\n" + body + "\n", { mode: 0o700 });
  stub(
    "uname",
    'case "$1" in -s) echo "${OS:-Linux}";; -m) echo "${CPU:-x86_64}";; *) exit 9;; esac',
  );
  stub(
    "systemctl",
    `echo "$*" >> "$HOME/service"
case "$*" in
  "--user show --property=Version") exit "\${MANAGER:-0}" ;;
  "--user is-active whaleshark-server.service") echo "\${SERVICE:-inactive}"; [ "$SERVICE" = active ] && exit 0; exit 3 ;;
  *) exit 92 ;;
esac`,
  );
  stub(
    "loginctl",
    `echo "$*" >> "$HOME/login"
case "$*" in
 "--no-ask-password show-user $(id -u) --property=Linger --value") echo "\${LINGER:-no}";;
 "--no-ask-password enable-linger $(id -u)") exit "\${ENABLE:-0}";;
 *) exit 90;;
esac`,
  );
  stub("getconf", '[ "$*" = GNU_LIBC_VERSION ] && echo "glibc 2.28"');
  stub("ldd", "echo musl >&2");
  stub("df", '[ "$1" = -Pk ] && [ -d "$2" ] && echo "fs 999999 1 ${FREE:-716800} 2% /"');
  stub("tailscale", "exit 1");
  const bundleDir = join(root, "fixture");
  makeBundle(bundleDir, { version: bundleVersion, files: { node: fakeNode } });
  const file = await packRelease({ bundleDir, arch: "x64", version: bundleVersion, mtime: 0 });
  const data = readFileSync(file);
  env.FILE = file;
  env.URL = serverReleaseUrl(bundleVersion, "x64");
  const record = {
    name: serverReleaseFileName(bundleVersion, "x64"),
    size: data.length,
    sha256: sha(data),
  };
  const release: ServerRelease = {
    version: bundleVersion,
    files: {
      "linux-x64": record,
      "linux-arm64": { ...record, name: serverReleaseFileName(bundleVersion, "arm64") },
    },
  };
  const download = `echo "$*" >> "$HOME/downloads"
[ -z "$FETCH_EXIT" ] || exit "$FETCH_EXIT"
if [ -n "$HTTP" ]; then echo "HTTP $HTTP" >&2; exit 22; fi
cat "$FILE"`;
  stub(
    "curl",
    `case "$*" in
  "-fsSL --max-time 600 --proto-redir =https $URL") ;;
  "-fsSL --max-time 600 --proto-redir =https -D "*" $URL")
    printf 'HTTP/1.1 302 Found\\r\\nLocation: https://example.com\\r\\n\\r\\nHTTP/2 %s \\r\\n\\r\\n' "\${HTTP:-200}" > "$7" ;;
  *) exit 91 ;;
esac
` + download,
  );
  stub(
    "wget",
    'read -r next; [ "$next" = "$URL" ] && [ "$*" = "-q -T 60 -O - --https-only --max-redirect=0 --server-response -i -" ] || exit 92\n[ -z "$HTTP" ] || { echo "  HTTP/1.1 $HTTP Not Found" >&2; exit 8; }\n' +
      download,
  );
  const remote = (extra: Record<string, string> = {}, options: StandInScript = {}) =>
    setStandIn(bin, { setup: "script", home, env: { ...env, ...extra }, ...options });
  remote();
  const prompts = new AskpassServer();
  const app = { name: "test", version: bundleVersion };
  const logs: string[] = [];
  const processes = trackedSpawn();
  const links = sshLinks({
    env,
    prompts,
    app,
    spawn: processes.spawn,
    log: (line) => logs.push(line),
  });
  expect(await prompts.listen(links.folder, process.execPath, helper)).toBe(true);
  const questions: Prompt[] = [];
  const page = {
    show: (p: Prompt | null) => {
      if (p) questions.push(p);
    },
    open: () => {},
  };
  prompts.attach(page);
  const store = new MachineStore(root);
  store.write({ machines: [{ ...entry, connectAtStart: false }] });
  const local = new ServerConnection({
    app,
    socket: "local",
    openCarrier: () => {
      throw new Error("unexpected local link");
    },
  });
  const registry = new MachineRegistry({ local, store, ...links });
  const target = registry.target(entry.id)!;
  const setup = new Setup({ home, env, commands: links.commands, registry, release });
  logs.length = 0;
  const steps: Step[] = [];
  const invoke = (
    action: RemoteRun["action"],
    script: string,
    kind: RemoteRun["kind"] = "background",
  ) =>
    links.commands.get(target.connection)!((deps, client) =>
      runRemote(deps, client, {
        action,
        script,
        kind,
        signal: target.signal,
        progress: (step) => steps.push(step),
      }),
    );
  const pair = scripts(release, "x64", run);
  const stage = () => invoke("stage", pair.stage);
  const install = () => invoke("install", pair.install);
  const probe = async () => parseProbe(await invoke("probe", probeScript));
  const fileText = (name: string) => readFileSync(join(home, name), "utf8");
  return {
    home,
    root,
    bin,
    env,
    program,
    release,
    remote,
    logs,
    questions,
    prompts,
    page,
    registry,
    store,
    setup,
    links,
    target,
    invoke,
    steps,
    probe,
    stage,
    install,
    fileText,
    stub,
    dispose: async () => {
      registry.close();
      prompts.close();
      processes.killAll();
      await until(() => processesWith(root).length === 0, "every process of the test to end");
      await remove();
    },
  };
}
let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture();
});
afterEach(async () => {
  await f?.dispose();
});

test("probe, stage and install from a private directory through the command before attach exists", async () => {
  f.remote({}, { stdout: "login noise", stderr: "hostile banner\n" });
  expect(await f.probe()).toEqual({
    os: "Linux",
    arch: "x86_64",
    libc: "glibc 2.28",
    systemd: true,
    linger: "no",
    fetch: "curl",
    packages: "none",
    tools: ["sha256sum", "tar", "gzip"],
    free: 716800,
    service: false,
    update: null,
    result: null,
    current: null,
    versions: [],
  });
  const staged = await f.stage();
  expect(staged.output.error).toBe("");
  expect(staged.output.completeStage, staged.output.text + staged.output.error).toBe(true);
  expect(staged.code).toBe(0);
  const installed = await f.install();
  expect(installed.code, installed.output.error).toBe(0);
  expect(installed.output.error).toContain("Lingering");
  expect(f.fileText("calls")).toBe("lib/main.js install\n");
  expect(readdirSync(f.program).sort()).toEqual([version, "current"]);
  expect((await f.probe()).current).toBe(version);
  expect(localVersions(f)).toEqual({ current: version, versions: [version] });
  expect(f.steps).toEqual([
    "probe",
    "space",
    "download",
    "verify",
    "unpack",
    "install",
    "cleanup",
    "probe",
  ]);
  for (const { args, hasToken } of standInCalls(f.bin).filter((c) => c.args.includes("--"))) {
    expect(args.slice(-3)).toEqual(["--", entry.host, "sh -s"]);
    expect(args).toContain("ControlMaster=yes");
    expect(hasToken).toBe(false);
  }
  expect(f.logs).toEqual([]);
});
test("the probe falls back to musl and wget and distinguishes missing tools", async () => {
  rmSync(join(f.bin, "getconf"));
  rmSync(join(f.bin, "curl"));
  rmSync(join(f.bin, "loginctl"));
  f.remote({ CPU: "aarch64", MANAGER: "1" });
  expect(await f.probe()).toMatchObject({
    libc: "musl",
    fetch: "wget",
    arch: "aarch64",
    systemd: false,
    linger: "unknown",
  });
  expect((await f.stage()).code).toBe(0);
  expect(f.fileText("downloads")).toContain("-T 60 -O -");
  rmSync(join(f.bin, "wget"));
  rmSync(join(f.bin, "gzip"));
  expect(await f.probe()).toMatchObject({ fetch: "none", tools: ["sha256sum", "tar"] });
});
test.each([
  ["curl", "77"],
  ["curl", "60"],
  ["wget", "5"],
])("%s that cannot check certificates says what to install", async (program, code) => {
  if (program === "wget") rmSync(join(f.bin, "curl"));
  f.remote({ FETCH_EXIT: code });
  const failed = await f.setup.invoke("install", entry.id);
  expect(failed.ok).toBe(false);
  expect(failed.message).toContain("install the package ca-certificates, then try again");
  expect(existsSync(join(f.home, "calls"))).toBe(false);
});
test("another failed download says nothing about certificates", async () => {
  f.remote({ FETCH_EXIT: "6" });
  expect((await f.setup.invoke("install", entry.id)).message).not.toContain("certificates");
});
test("a server that cannot start is not installed, and the message names what is missing", async () => {
  f.remote({ NODE_BROKEN: "yes" });
  const failed = await f.setup.invoke("install", entry.id);
  expect(failed).toMatchObject({ ok: false, report: { current: null, versions: [] } });
  expect(failed.message).toContain(
    "The server cannot start on Build box, so nothing was installed.",
  );
  expect(failed.message).toContain(missingLibrary);
  expect(existsSync(join(f.home, "calls"))).toBe(false);
});
test("the probe names the first package manager it finds", async () => {
  f.stub("pacman", "exit 90");
  expect((await f.probe()).packages).toBe("pacman");
  f.stub("apt", "exit 90");
  expect((await f.probe()).packages).toBe("apt");
});
test.each(["hash", "wget", "space"])("refuse %s before unpacking", async (reason) => {
  const file = f.release.files["linux-x64"];
  if (reason === "hash") file.sha256 = "f".repeat(64);
  if (reason === "wget") rmSync(join(f.bin, "curl"));
  if (reason === "wget") f.remote({ HTTP: "404" });
  if (reason === "space") f.remote({ FREE: "716799" });
  const { output, code } = await f.invoke("stage", scripts(f.release, "x64", run).stage);
  expect(code).not.toBe(0);
  expect(f.steps).not.toContain("unpack");
  expect(existsSync(join(f.program, ".stage-" + run))).toBe(false);
  if (reason === "space") {
    expect(output.text).toContain("SPACE 716799");
    expect(existsSync(join(f.home, "downloads"))).toBe(false);
  } else expect(output.error).toContain(reason === "wget" ? "wget exit code 8" : "checksum");
});
test.each(["curl", "wget"])(
  "a nightly whose archive is gone asks for an app update, with %s",
  async (program) => {
    const nightly = "0.0.1-nightly.20261222.1";
    await f.dispose();
    f = await fixture(nightly);
    if (program === "wget") rmSync(join(f.bin, "curl"));
    f.remote({ HTTP: "404" });
    expect(await f.setup.invoke("install", entry.id)).toMatchObject({
      ok: false,
      message: "This build is too old to install a server. Update Whaleshark first.",
    });
    if (program === "curl") expect(f.fileText("downloads")).toContain(" -D ");
    expect(existsSync(join(f.home, "calls"))).toBe(false);
    f.remote({ HTTP: "500" });
    const failed = await f.setup.invoke("install", entry.id);
    expect(failed.ok).toBe(false);
    expect(failed.message).toContain("The server could not be downloaded. Nothing was installed.");
    f.remote();
    expect(await f.setup.invoke("install", entry.id)).toMatchObject({
      ok: true,
      report: { current: nightly },
    });
  },
);
test.each(["curl", "wget"])(
  "a stable build whose archive is gone fails as before, with %s",
  async (program) => {
    if (program === "wget") rmSync(join(f.bin, "curl"));
    f.remote({ HTTP: "404" });
    const result = await f.setup.invoke("install", entry.id);
    expect(result.ok).toBe(false);
    expect(result.message).toContain("The server could not be downloaded. Nothing was installed.");
    expect(result.message).not.toContain("MISSING");
    if (program === "curl") expect(f.fileText("downloads")).not.toContain(" -D ");
  },
);
test("cleanup distinguishes a stale stage from a link, a different name and an active stage", async () => {
  mkdirSync(f.program, { recursive: true, mode: 0o700 });
  const old = join(f.program, ".stage-111111111111");
  const busy = join(f.program, ".stage-222222222222");
  const link = join(f.program, ".stage-333333333333");
  const other = join(f.program, ".stage-44444444444g");
  for (const path of [old, busy, other]) mkdirSync(path, { mode: 0o700 });
  symlinkSync(String(process.pid), join(busy, ".active"));
  symlinkSync(other, link);
  for (const path of [old, busy, other]) utimesSync(path, 0, 0);
  expect((await f.stage()).code).toBe(0);
  expect(existsSync(old)).toBe(false);
  for (const path of [busy, link, other]) expect(existsSync(path)).toBe(true);
  expect((await f.stage()).code).not.toBe(0);
  const stage = join(f.program, ".stage-" + run);
  chmodSync(stage, 0o777);
  expect((await f.install()).code).toBe(4);
  rmSync(stage, { recursive: true });
  symlinkSync(other, stage);
  expect((await f.install()).code).toBe(4);
  chmodSync(f.program, 0o777);
  expect((await f.stage()).code).toBe(4);
});
test("a direct person attempt can ask, ends on the script marker and rejects a stale answer", async () => {
  const answer = randomBytes(8).toString("hex");
  f.remote({}, { questions: [{ prompt: "Password:", expectedHash: sha(answer + "\n") }] });
  const check = f.invoke("probe", probeScript, "person");
  await until(() => !!f.questions.length, "prompt");
  const q = f.questions[0]!;
  f.prompts.respond(f.page, "answer", entry.id, q.id, answer);
  expect((await check).code).toBe(0);
  f.remote({}, { questions: [{ prompt: "Password:" }] });
  const next = f.invoke("probe", probeScript, "person");
  await until(() => f.questions.length === 2, "second prompt");
  f.prompts.respond(f.page, "answer", entry.id, q.id, answer);
  f.prompts.respond(f.page, "cancel", entry.id, f.questions[1]!.id);
  await expect(next).rejects.toThrow("Cancelled");
  expect(f.logs).toEqual([]);
});
test("local and remote rollback use the installed bundle with no data or version arguments", async () => {
  await f.stage();
  await f.install();
  const data = { from: version, to: "1.2.2" };
  const env = {
    ...f.env,
    PREVIEW: JSON.stringify({ ...data, restoresBackupFrom: null }),
    RESULT: JSON.stringify({ ...data, restoredBackup: null, keptDatabase: null }),
  };
  f.remote(env);
  for (const action of ["rollbackPreview", "rollback"] as const) {
    const preview = action === "rollbackPreview";
    const a = await f.invoke(action, rollbackScript(preview));
    const b = await localRollback(
      { home: f.home, env: { ...env, NODE_OPTIONS: "test", ELECTRON_RUN_AS_NODE: "1" } },
      { action, signal: f.target.signal, progress: () => {} },
    );
    expect(a.code).toBe(0);
    expect(b.code).toBe(0);
    expect(rollbackResult(a, preview)).toEqual(rollbackResult(b, preview));
  }
  expect(f.fileText("calls").match(/rollback --dry-run --json/g)).toHaveLength(2);
  expect(f.fileText("calls").match(/rollback --json/g)).toHaveLength(2);
});

test("a client can probe its remote release without any local setup target", async () => {
  writeFileSync(join(f.root, "server-release.json"), JSON.stringify(f.release));
  const registry = new MachineRegistry({ store: new MachineStore(f.root), ...f.links });
  try {
    const setup = new Setup({
      registry,
      home: f.home,
      env: f.env,
      commands: f.links.commands,
      release: carriedRelease(true, f.root, version),
    });
    for (const action of ["install", "probe", "rollback", "update", "enableLinger"])
      expect(await setup.invoke(action, "local")).toMatchObject({ ok: false });
    expect(await setup.localInstall()).toMatchObject({ ok: false });
    expect(await setup.invoke("probe", entry.id)).toMatchObject({
      ok: true,
      report: { version, size: f.release.files["linux-x64"].size },
    });
  } finally {
    registry.close();
  }
});

test("the packaged release must match both app and carried bundle, including build metadata", () => {
  const path = join(f.root, "server-release.json");
  const read = () => carriedRelease(true, f.root, version, { version });
  expect(read()).toBeUndefined();
  for (const data of ["{", JSON.stringify(f.release) + " ".repeat(4096), '{"version":"invalid"}']) {
    writeFileSync(path, data);
    expect(read()).toBeUndefined();
  }
  writeFileSync(path, JSON.stringify(f.release).padEnd(4096));
  expect(read()).toEqual(f.release);
  expect(carriedRelease(false, f.root, version)).toBeUndefined();
  expect(carriedRelease(true, f.root, version, { version: "1.2.3" })).toBeUndefined();
  expect(carriedRelease(true, f.root, "1.2.3")).toBeUndefined();
});

test.each([0, 8])(
  "the installer exits with %i after changing current, and the row is checked again",
  async (code) => {
    f.remote({ INSTALL_EXIT: String(code) });
    f.registry.machines.choose("local");
    const steps: Step[] = [];
    f.setup.progress = (event) => steps.push(event.step);
    const first = f.setup.invoke("install", entry.id);
    expect(await f.setup.invoke("install", entry.id)).toMatchObject({
      ok: false,
      message: "Setup is already running on Build box.",
    });
    const result = await first;
    expect(result, JSON.stringify(result)).toMatchObject({
      ok: code === 0,
      report: { current: version, system: { linger: "no" } },
    });
    if (code === 0) expect(result).not.toHaveProperty("message");
    else expect(result.message).toContain("already runs a newer");
    expect(steps.at(-1)).toBe("probe");
    expect(
      f
        .fileText("calls")
        .split("\n")
        .filter((x) => x.endsWith("install")),
    ).toHaveLength(1);
    expect(standInCalls(f.bin).at(-1)?.hasToken).toBe(false);
    expect(f.registry.machines.chosen()).toBe("local");
    if (code !== 0) return;
    const calls = standInCalls(f.bin).filter(
      (c) => c.args.includes("--") && !c.args.includes("-G"),
    );
    const retry = calls.findIndex((c) => c.args.at(-1) !== "sh -s");
    expect(retry).toBeGreaterThan(0);
    expect(
      calls.slice(retry).map((c) => [c.args.at(-1) === "sh -s", c.args.includes("BatchMode=yes")]),
    ).toEqual([
      [false, false],
      [true, true],
    ]);
  },
);

test.each(["old", "newer", "live"] as const)(
  "the link reports %s and only the matching old server accepts confirmation",
  async (kind) => {
    const older = join(f.program, "1.0.0");
    mkdirSync(older, { recursive: true, mode: 0o700 });
    symlinkSync("1.0.0", join(f.program, "current"));
    const protocol = kind === "live" ? protocolMajor : protocolMajor + (kind === "newer" ? 1 : -1);
    const hello = Buffer.concat([
      Buffer.from("WHALESHARK-ATTACH 1 ok\n"),
      preamble,
      encodeMessage({
        type: "hello",
        protocol,
        features: [],
        app: { name: "server", version: "1.0.0" },
      }),
    ]);
    writeFileSync(join(f.home, "hello"), hello);
    writeFileSync(
      join(older, "node"),
      "#!/bin/sh\n" + (kind === "old" ? "exit 2" : 'cat "$HOME/hello"\ncat >/dev/null'),
      { mode: 0o700 },
    );
    f.registry.connect(entry.id);
    const expected =
      kind === "live" ? "connected" : kind === "old" ? "not-installed" : "incompatible";
    await until(() => f.target.connection.state.state === expected, expected);
    if (kind === "live") {
      const socket = join(f.links.folder, entry.id + ".ctl");
      writeFileSync(socket, "master");
      const a = f.setup.invoke("probe", entry.id, "background");
      const b = f.setup.invoke("probe", entry.id, "background");
      expect(await a).toMatchObject({ ok: true, report: { current: "1.0.0" } });
      expect(await b).toEqual(await a);
      const clients = standInCalls(f.bin).filter((c) => c.args.at(-1) === "sh -s");
      expect(clients).toHaveLength(1);
      expect(clients[0]!.args).toEqual(
        expect.arrayContaining([
          "ControlMaster=no",
          "ControlPath=" + socket,
          "ProxyCommand=false",
          "BatchMode=yes",
        ]),
      );
      expect(readFileSync(socket, "utf8")).toBe("master");
      rmSync(socket);
      f.remote({}, { exit: 255, stderr: "login banner\n" });
      const dropped = await f.setup.invoke("probe", entry.id);
      expect(dropped.ok).toBe(false);
      expect(dropped.message).not.toContain("banner");
      expect(standInCalls(f.bin).at(-1)?.args).toContain("ProxyCommand=false");
      return;
    }
    expect((await f.setup.invoke("update", entry.id, "now")).ok).toBe(false);
    if (kind !== "newer") expect((await f.setup.invoke("update", entry.id, "idle")).ok).toBe(false);
    expect(existsSync(join(f.home, "downloads"))).toBe(false);
    const result = await f.setup.invoke("update", entry.id, "now", true);
    if (kind === "newer") {
      expect(result.ok).toBe(false);
      expect(existsSync(join(f.home, "downloads"))).toBe(false);
    } else {
      expect(result).toMatchObject({ ok: true, report: { current: version } });
      expect(f.fileText("calls").match(/install/g)).toHaveLength(1);
      expect(f.fileText("downloads").trim().split("\n")).toHaveLength(1);
    }
  },
);
test("editing the route during a direct probe cancels the old result", async () => {
  f.remote({}, { hang: true });
  const pending = f.setup.invoke("probe", entry.id);
  await until(() => standInCalls(f.bin).some((c) => c.args.at(-1) === "sh -s"), "direct probe");
  f.registry.save({ ...entry, host: "other.test" });
  expect(await pending).toMatchObject({
    ok: false,
    message: expect.stringContaining("no longer exists"),
  });
  expect(f.target.signal.aborted).toBe(true);
});
test("a lingering failure gives the placeholder, a successful retry checks the result", async () => {
  f.remote({ ENABLE: "1" });
  expect(await f.setup.invoke("enableLinger", entry.id)).toEqual({
    ok: false,
    message:
      "Build box needs an administrator for this. Run sudo loginctl enable-linger <user> on Build box, then press Check again.",
  });
  f.remote({ LINGER: "yes" });
  const kept = await f.setup.invoke("enableLinger", entry.id);
  expect(kept).toMatchObject({ ok: true, report: { system: { linger: "yes" } } });
  expect(kept).not.toHaveProperty("message");
  expect(
    f
      .fileText("login")
      .split("\n")
      .filter((line) => line.includes("enable-linger")),
  ).toEqual(Array(2).fill(`--no-ask-password enable-linger ${process.getuid!()}`));
  expect(standInCalls(f.bin).every((c) => !c.args.join(" ").includes("sudo"))).toBe(true);
});

test.each(["not a version", "../1.2.3"])(
  "a broken current link to %j is not an absent server",
  async (target) => {
    mkdirSync(f.program, { recursive: true });
    symlinkSync(target, join(f.program, "current"));
    await expect(f.probe()).rejects.toThrow();
    expect(() => localVersions(f)).toThrow();
  },
);
test("stage first and abandon the waiting change on cancel", async () => {
  mkdirSync(join(f.program, "1.0.0"), { recursive: true });
  symlinkSync("1.0.0", join(f.program, "current"));
  let waiting = false;
  f.setup.progress = (event) => {
    waiting = !!event.waiting;
  };
  const update = f.setup.invoke("update", entry.id, "idle");
  await until(() => waiting, "update waiting for idle");
  const stages = () => readdirSync(f.program).filter((name) => /^\.stage-[a-f0-9]{12}$/.test(name));
  expect(stages()).toHaveLength(1);
  expect((await f.setup.invoke("update", entry.id, "now")).ok).toBe(false);
  await f.setup.invoke("cancelUpdate", entry.id);
  expect((await update).ok).toBe(true);
  waiting = false;
  const next = f.setup.invoke("update", entry.id, "idle");
  await until(() => waiting, "another wait");
  expect(stages()).toHaveLength(2);
  await f.setup.invoke("cancelUpdate", entry.id);
  await next;
  expect(existsSync(join(f.home, "calls"))).toBe(false);
});

function checkoutService() {
  const units = join(f.env.XDG_CONFIG_HOME!, "systemd/user");
  mkdirSync(units, { recursive: true });
  writeFileSync(join(units, "whaleshark-server.service"), "");
}

describe("a connection that is being added", () => {
  const input = { host: "new.example.test", connectAtStart: true };
  const summary = (id: string) => f.registry.list().find((row) => row.id === id)!;
  async function add() {
    const added = f.registry.save(input);
    if (!added.ok) throw new Error(added.message);
    await until(() => summary(added.id).state.state === "not-installed", "a computer without it");
    expect(summary(added.id).adding).toBe(true);
    return added.id;
  }
  const saved = (id: string) => f.store.read().data.machines.find((row) => row.id === id);
  function hangingDownload() {
    rmSync(join(f.bin, "curl"));
    f.stub(
      "curl",
      'echo started >> "$HOME/downloads"\nwhile [ ! -e "$HOME/end" ]; do /usr/bin/sleep 0.05; done\nexit 1',
    );
    return {
      started: () => existsSync(join(f.home, "downloads")),
      end: () => writeFileSync(join(f.home, "end"), ""),
    };
  }

  test("a stopped service with a dangling current can restore only that release", async () => {
    const id = await add();
    checkoutService();
    mkdirSync(f.program, { recursive: true });
    const link = join(f.program, "current");
    symlinkSync("1.2.3", link);
    const broken = await f.probe();
    await f.setup.invoke("install", id, "replace");
    expect(readlinkSync(link)).toBe("1.2.3");
    expect(broken).toMatchObject({ current: "1.2.3", service: true, incomplete: true });
  });

  test.each(["node", "lib/main.js"])("repair a release missing %s", async (file) => {
    const id = await add();
    checkoutService();
    const dir = join(f.program, version);
    makeBundle(dir, { version, files: { node: fakeNode } });
    symlinkSync(version, join(f.program, "current"));
    expect((await f.probe()).incomplete).toBeFalsy();
    rmSync(join(dir, file));
    expect((await f.probe()).incomplete).toBe(true);
    expect(await f.setup.invoke("install", id, "replace")).toMatchObject({ ok: true });
    expect(existsSync(join(dir, file))).toBe(true);
  });

  test("a dangling current matching the app restores the bundle", async () => {
    const id = await add();
    checkoutService();
    mkdirSync(f.program, { recursive: true });
    const link = join(f.program, "current");
    symlinkSync(version, link);
    expect(await f.setup.invoke("install", id, "replace")).toMatchObject({ ok: true });
    expect(existsSync(join(f.program, version, "node"))).toBe(true);
    expect(f.fileText("service")).toContain("--user is-active whaleshark-server.service");
  });

  test("gets the server, and leaves nothing to dismiss", async () => {
    const id = await add();
    const seen: Progress[] = [];
    f.setup.progress = (event) => seen.push(event);
    const retry = vi.spyOn(f.registry, "retry");
    const reply = await f.setup.invoke("install", id);
    expect(reply).toMatchObject({ ok: true, report: { current: version } });
    expect(retry.mock.calls).toEqual([[id, "person"]]);
    expect(reply).not.toHaveProperty("message");
    expect(summary(id).adding).toBeUndefined();
    expect(saved(id)).not.toHaveProperty("adding");
    expect(seen.every((event) => event.installing)).toBe(true);
    const cancellable = (step: Step) => seen.find((event) => event.step === step)?.cancellable;
    expect(seen.find((event) => event.step === "download")?.report).toMatchObject({ version });
    expect([cancellable("download"), cancellable("install")]).toEqual([true, false]);
  });

  test("another try by the app itself never asks to sign in", async () => {
    const id = await add();
    const retry = vi.spyOn(f.registry, "retry");
    const begin = vi.spyOn(f.prompts, "begin");
    expect(await f.setup.invoke("install", id, "again")).toMatchObject({
      ok: true,
      report: { current: version },
    });
    expect(retry.mock.calls).toEqual([[id, "background"]]);
    expect(begin).not.toHaveBeenCalled();
    expect(summary(id).adding).toBeUndefined();
  });

  test("an unsupported system gets no install, and the report says why", async () => {
    f.remote({ OS: "Darwin" });
    const id = await add();
    const reply = await f.setup.invoke("install", id);
    expect(reply).toMatchObject({ ok: true, report: { unsupported: expect.any(String) } });
    expect(reply).not.toHaveProperty("message");
    expect(existsSync(join(f.home, "downloads"))).toBe(false);
  });

  test("a service from a checkout is left alone, also when it is stopped", async () => {
    checkoutService();
    const reply = await f.setup.invoke("install", await add());
    expect(reply).toMatchObject({ ok: true, report: { current: null, system: { service: true } } });
    expect(existsSync(join(f.home, "downloads"))).toBe(false);
  });

  test("missing tools are named, and nothing is installed", async () => {
    rmSync(join(f.bin, "gzip"));
    const reply = await f.setup.invoke("install", await add());
    expect(reply).toMatchObject({ ok: true, report: { missing: expect.stringContaining("gzip") } });
    expect(existsSync(join(f.home, "downloads"))).toBe(false);
  });

  test("a server that appeared meanwhile is not replaced", async () => {
    const id = await add();
    mkdirSync(join(f.program, "0.9.0"), { recursive: true, mode: 0o700 });
    symlinkSync("0.9.0", join(f.program, "current"));
    expect(await f.setup.invoke("install", id)).toEqual({
      ok: true,
      report: expect.objectContaining({ current: "0.9.0" }),
    });
    expect(existsSync(join(f.home, "downloads"))).toBe(false);
  });

  test.each(["cancel", "disconnect"])("%s stops the download and changes nothing", async (how) => {
    const { started, end } = hangingDownload();
    const id = await add();
    const install = f.setup.invoke("install", id);
    await until(started, "the download");
    if (how === "cancel") expect(await f.setup.invoke("cancelInstall", id)).toEqual({ ok: true });
    else f.registry.disconnect(id);
    const reply = await install;
    expect(reply.ok).toBe(true);
    expect(reply).not.toHaveProperty("message");
    expect(existsSync(join(f.home, "calls"))).toBe(false);
    expect(summary(id)).toMatchObject({ active: how === "cancel" });
    expect(summary(id).adding).toBe(how === "cancel" ? undefined : true);
    expect(await f.setup.invoke("cancelInstall", id)).toMatchObject({ ok: false });
    end();
  });

  test("a failure says what failed in plain words, and another try works", async () => {
    f.remote({ FETCH_EXIT: "6" });
    const id = await add();
    const failed = await f.setup.invoke("install", id);
    expect(failed).toMatchObject({ ok: false, report: { current: null } });
    expect(failed.message).toMatch(
      /^The server could not be downloaded\. Nothing was installed\. Check that .+ can reach github\.com\./,
    );
    expect(failed.message).not.toMatch(/STEP|STAGED/);
    expect(saved(id)?.adding).toBe(true);
    f.remote();
    expect(await f.setup.invoke("install", id)).toMatchObject({ ok: true });
    expect(saved(id)).not.toHaveProperty("adding");
  });

  test("an app that closes in the middle goes on at its next start, with one install", async () => {
    const { started, end } = hangingDownload();
    const id = await add();
    const cut = f.setup.invoke("install", id);
    expect(await f.setup.invoke("install", id)).toMatchObject({
      ok: false,
      message: expect.stringContaining("already running"),
    });
    await until(started, "the download");
    f.registry.close();
    expect((await cut).ok).toBe(false);
    expect(saved(id)?.adding).toBe(true);
    end();

    rmSync(join(f.bin, "curl"));
    f.stub("curl", 'cat "$FILE"');
    const registry = new MachineRegistry({ store: f.store, ...f.links });
    const next = new Setup({
      home: f.home,
      env: f.env,
      commands: f.links.commands,
      registry,
      release: f.release,
    });
    expect(registry.list().find((row) => row.id === id)?.adding).toBe(true);
    expect(await next.invoke("install", id)).toMatchObject({
      ok: true,
      report: { current: version },
    });
    expect(f.fileText("calls").match(/install/g)).toHaveLength(1);
    expect(saved(id)).not.toHaveProperty("adding");
    registry.close();
  });
});

test("an active checkout service needs a readable directory", async () => {
  checkoutService();
  f.remote({ SERVICE: "active" });
  const left = await f.setup.invoke("install", entry.id);
  expect(left).toMatchObject({ ok: true, report: { current: null, system: { service: true } } });
  expect(existsSync(join(f.home, "downloads"))).toBe(false);
  const result = await f.setup.invoke("install", entry.id, "replace");
  expect(result).toMatchObject({
    ok: false,
    message: expect.stringContaining("cannot tell whether a session is working"),
  });
  expect(f.fileText("service")).toContain("--user is-active whaleshark-server.service");
  expect(existsSync(join(f.home, "calls"))).toBe(false);
});
test("the archive on disk stops at size plus one byte", async () => {
  const file = f.release.files["linux-x64"];
  file.size -= 50;
  rmSync(join(f.bin, "stat"));
  f.stub(
    "stat",
    `case "$*" in *"/archive") /usr/bin/stat "$@" > "$HOME/bytes";; esac
exec /usr/bin/stat "$@"`,
  );
  expect((await f.invoke("stage", scripts(f.release, "x64", run).stage)).code).not.toBe(0);
  expect(Number(f.fileText("bytes"))).toBe(file.size + 1);
});
test("a symlink to an otherwise usable stage is refused", async () => {
  expect((await f.stage()).code).toBe(0);
  const stage = join(f.program, ".stage-" + run);
  const real = join(f.program, "real");
  renameSync(stage, real);
  symlinkSync(real, stage);
  rmSync(join(f.bin, "stat"));
  f.stub("stat", 'exec /usr/bin/stat -L "$@"');
  expect((await f.install()).code).toBe(4);
  expect(existsSync(join(f.home, "calls"))).toBe(false);
  expect(existsSync(real)).toBe(true);
});
test("no extra hidden file may accompany the unpacked bundle", async () => {
  rmSync(join(f.bin, "tar"));
  f.stub(
    "tar",
    `/usr/bin/tar "$@" || exit 4
for out do :; done
: > "$out/.other"`,
  );
  const result = await f.stage();
  expect(result.code).toBe(4);
  expect(result.output.error).toContain("Unexpected entry beside the server bundle.");
  expect(existsSync(join(f.home, "calls"))).toBe(false);
});
test.each(["wget", "curl"])("only HTTPS redirects are followed by %s", async (program) => {
  if (program === "wget") rmSync(join(f.bin, "curl"));
  f.stub(
    program,
    program === "curl"
      ? `case " $* " in *" --proto-redir =https "*) exit 1;; esac
cat "$FILE"`
      : `case " $* " in *" --https-only "*"--max-redirect=0 "*) echo '  Location: http://example.invalid/file' >&2; exit 8;; esac
cat "$FILE"`,
  );
  const reply = await f.setup.invoke("install", entry.id);
  expect(reply).toMatchObject({
    ok: false,
    message: expect.stringContaining("Only HTTPS redirects are allowed"),
  });
  expect(existsSync(join(f.home, "calls"))).toBe(false);
});
test("wget follows an HTTPS location as input and keeps the download bounded", async () => {
  rmSync(join(f.bin, "curl"));
  f.stub(
    "wget",
    `read -r next
case "$next" in
 "$URL") echo '  Location: https://example.invalid/a?b=1&c=2 [following]' >&2; exit 8 ;;
 'https://example.invalid/a?b=1&c=2') cat "$FILE" ;;
 *) exit 9 ;;
esac`,
  );
  expect((await f.stage()).code).toBe(0);
});

test("an expired stage removed by a failed download asks the app to stage again", async () => {
  expect((await f.stage()).code).toBe(0);
  const old = new Date(Date.now() - 3800_000);
  utimesSync(join(f.program, ".stage-" + run), old, old);
  f.remote({ FETCH_EXIT: "1" });
  const second = scripts(f.release, "x64", "aaaaaaaabbbb");
  expect((await f.invoke("stage", second.stage)).code).not.toBe(0);
  expect((await f.install()).code).toBe(updateCodes.missingStage);
});
