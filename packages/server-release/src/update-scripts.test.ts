import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { serverReleaseFileName, type ServerRelease } from "./release.ts";
import {
  cancelUpdateScript,
  handOverScript,
  hurryUpdateScript,
  probeScript,
  rollbackScript,
  SetupError,
  updateCodes,
  type HandOver,
} from "./setup.ts";

const version = "2.0.0+test";
const first = "0123456789ab";
const second = "ba9876543210";
const unit = "whaleshark-update.service";

let home: string;
let release: ServerRelease;

const program = () => join(home, "it's a share", "whaleshark", "server");
const unitFile = () => join(home, "config", "systemd", "user", unit);
const job = (run: string) => join(program(), `.update-${run}`);
const calls = () => readFileSync(join(home, "calls"), "utf8");

function script(name: string, body: string) {
  writeFileSync(join(home, "bin", name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

function run(text: string, env: Record<string, string> = {}) {
  const { status, stdout, stderr } = spawnSync("sh", ["-s"], {
    input: text,
    encoding: "utf8",
    env: environment(env),
  });
  return { status, stdout, stderr };
}

const environment = (env: Record<string, string> = {}) => ({
  PATH: `${join(home, "bin")}:/usr/bin:/bin`,
  HOME: home,
  XDG_DATA_HOME: join(home, "it's a share"),
  XDG_CONFIG_HOME: join(home, "config"),
  ...env,
});

const handOver = (id: string, options: Partial<HandOver> = {}) =>
  run(handOverScript(release, "x64", id, { by: "person", now: false, ...options }));

function interruptPublication(
  id: string,
  options: Partial<HandOver> = {},
  before = 'mkdir -p "$config/systemd/user"',
) {
  const start = handOverScript(release, "x64", id, { by: "person", now: false, ...options });
  const interrupted = start.replace(before, () => `kill -KILL $$\n${before}`);
  expect(run(interrupted).status).toBeNull();
  expect(readlinkSync(join(program(), ".update"))).toBe(`.update-${id}`);
}

const lines = () =>
  run(probeScript)
    .stdout.split("\n")
    .filter((line) => /^(update|result)=/.test(line));

/** What the service manager would run. */
const service = (id: string) =>
  spawnSync("sh", [join(job(id), "run.sh")], { encoding: "utf8", env: { HOME: home } });

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "update-scripts-"));
  mkdirSync(join(home, "bin"));
  mkdirSync(program(), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, "calls"), "");
  script("systemctl", `echo "$*" >> "${home}/calls"\n[ ! -e "${home}/refuse" ] || exit 1`);
  script("curl", `echo curl >> "${home}/calls"\ncat "${home}/archive"`);
  script("sleep", "exit 0");
  const name = serverReleaseFileName(version, "x64");
  const folder = name.slice(0, -".tar.gz".length);
  mkdirSync(join(home, "made", folder), { recursive: true });
  writeFileSync(
    join(home, "made", folder, "node"),
    `#!/bin/sh\necho "node $*" >> "${home}/calls"\necho "$PATH" > "${home}/path"\n`,
    { mode: 0o700 },
  );
  execFileSync("tar", ["-czf", join(home, "archive"), "-C", join(home, "made"), folder]);
  const data = readFileSync(join(home, "archive"));
  const file = { size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
  release = {
    version,
    files: {
      "linux-x64": { name, ...file },
      "linux-arm64": { name: serverReleaseFileName(version, "arm64"), ...file },
    },
  };
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe.skipIf(process.platform !== "linux")("on the computer", () => {
  test.each([
    ["1.4.0", "1.10.0"],
    ["1.5.0-nightly.20261201.1", "2.0.0"],
  ])(
    "rollback from 1.5.0 replaces cancellation of %s and keeps cancellation of %s",
    (older, newer) => {
      mkdirSync(join(program(), "1.5.0"));
      symlinkSync("1.5.0", join(program(), "current"));
      const result = join(program(), ".update-result");
      writeFileSync(
        join(program(), "1.5.0", "node"),
        `#!/bin/sh
echo 'undone 1.5.0 ' > ../.update-result
echo rolled
exit 1
`,
        { mode: 0o700 },
      );
      for (const cancelled of [older, newer]) {
        writeFileSync(result, `cancelled ${cancelled}\n`);
        expect(run(rollbackScript(false))).toEqual({ status: 1, stdout: "rolled\n", stderr: "" });
        expect(readFileSync(result, "utf8").trim()).toBe(
          cancelled === newer ? `cancelled ${newer}` : "undone 1.5.0",
        );
      }
    },
  );

  test("a hand-over leaves a job and an enabled service, and the probe tells it", () => {
    expect(lines()).toEqual(["update=none", "result=none"]);
    expect(handOver(first)).toMatchObject({ status: 0, stdout: "HANDED\n" });
    expect(lines()).toEqual([`update=${first} person download ${version}`, "result=none"]);
    expect(readFileSync(unitFile(), "utf8")).toContain(
      `ExecStart=/bin/sh "${join(job(first), "run.sh")}"`,
    );
    expect(calls()).toContain(`--user enable ${unit}`);
    expect(calls()).toContain(`--user restart ${unit}`);
    expect(statSync(job(first)).mode & 0o077).toBe(0);
    expect(statSync(join(job(first), "env")).mode & 0o077).toBe(0);
  });

  test("a handover interrupted after publishing the link can be retried", () => {
    interruptPublication(first);
    expect(existsSync(unitFile())).toBe(false);
    expect(lines()).toEqual([
      "update=none",
      `result=failed ${version} The service manager there did not take the update.`,
    ]);
    expect(handOver(second).status).toBe(0);
    expect(lines()[0]).toBe(`update=${second} person download ${version}`);
    expect(calls()).toContain(`--user restart ${unit}`);
  });

  test("a previous unit cannot run an interrupted replacement", () => {
    expect(handOver(first, { by: "itself" }).status).toBe(0);
    interruptPublication(second, { replaces: first });
    expect(readFileSync(unitFile(), "utf8")).toContain(job(first));
    expect(lines()[0]).toBe("update=none");
  });

  test.each(["idle", "pending", "failed"])("reload an interrupted replacement (%s)", (state) => {
    script(
      "systemctl",
      `case "$2" in
  is-enabled) echo enabled ;;
  show) echo ActiveState=inactive; if [ -e "$HOME/pending" ]; then echo Job=42; fi ;;
  daemon-reload)
    if [ -e "$HOME/loaded" ]; then
      test -L "${program()}"/.handover-probe-* || exit 1
      case "${state}" in failed) exit 1 ;; pending) touch "$HOME/pending" ;; esac
    fi
    cp "${unitFile()}" "$HOME/loaded" ;;
  start) cp "$HOME/loaded" "$HOME/started" ;;
esac`,
    );
    expect(handOver(first, { by: "itself" }).status).toBe(0);
    writeFileSync(join(job(first), "state"), "wait");
    interruptPublication(second, { replaces: first }, "systemctl --user daemon-reload &&");
    expect(readFileSync(join(home, "loaded"), "utf8")).toContain(job(first));
    expect(readFileSync(unitFile(), "utf8")).toContain(job(second));
    const result = lines();
    if (state === "failed") {
      expect(result).toEqual([
        "update=none",
        `result=failed ${version} The service manager there did not take the update.`,
      ]);
    } else expect(result[0]).toContain(second);
    if (state === "idle")
      expect(readFileSync(join(home, "started"), "utf8")).toContain(job(second));
    else expect(existsSync(join(home, "started"))).toBe(false);
  });

  test("a probe during publication leaves the handover alone", () => {
    script("probe", probeScript);
    script(
      "mv",
      `/bin/mv "$@" || exit 1
if [ "$3" = "${program()}/.update" ]; then probe > "$HOME/probe"; fi`,
    );
    expect(handOver(first).status).toBe(0);
    expect(readFileSync(join(home, "probe"), "utf8")).toContain(`update=${first} person download`);
    expect(lines()[0]).toContain(first);
  });

  test("only an abandoned install gives way to repair", () => {
    expect(handOver(first).status).toBe(0);
    writeFileSync(join(job(first), "state"), "install");
    symlinkSync(version, join(program(), "current"));
    for (const reply of ["ActiveState=active", "ActiveState=inactive\nJob=42", ""]) {
      script("systemctl", `echo "${reply}"`);
      expect(lines()[0]).toBe(`update=${first} person install ${version}`);
    }
    script("systemctl", "echo ActiveState=inactive");
    expect(run(probeScript).stdout).toContain("incomplete=yes");
    expect(lines()).toEqual([
      "update=none",
      `result=failed ${version} The update stopped during installation.`,
    ]);
    expect(existsSync(job(first))).toBe(true);
  });

  test("a service file left disabled and inactive cannot keep a job waiting", () => {
    expect(handOver(first).status).toBe(0);
    script(
      "systemctl",
      'case "$2" in is-enabled) echo disabled ;; show) echo ActiveState=inactive ;; esac',
    );
    expect(lines()[0]).toBe("update=none");
    expect(handOver(second).status).toBe(0);
  });

  test("a handover interrupted after enable starts only when no start is pending", () => {
    interruptPublication(first, {}, 'systemctl --user restart "$unit"');
    expect(calls()).toContain(`--user enable ${unit}`);
    expect(calls()).not.toContain(`--user restart ${unit}`);
    script(
      "systemctl",
      `echo "$*" >> "$HOME/calls"
case "$2" in
  is-enabled) echo enabled ;;
  show) echo ActiveState=inactive; if [ -e "$HOME/pending" ]; then echo Job=42; fi ;;
  start) test -L "${program()}"/.handover-probe-* ;;
esac`,
    );
    writeFileSync(join(home, "pending"), "");
    expect(lines()[0]).toContain(first);
    expect(calls()).not.toContain(`--user start ${unit}`);
    rmSync(join(home, "pending"));
    expect(lines()[0]).toContain(first);
    expect(calls()).toContain(`--user start ${unit}`);
    writeFileSync(join(job(first), "starts"), "1");
    expect(lines()[0]).toContain(first);
    expect(calls().match(/--user start /g)).toHaveLength(1);
  });

  test("the service downloads, checks and starts the updater of the new server", () => {
    handOver(first);
    expect(service(first).status).toBe(0);
    expect(calls()).toContain(`node --disable-sigusr1 lib/main.js update ${job(first)}`);
    expect(readFileSync(join(home, "path"), "utf8")).toContain(join(home, "bin"));
    writeFileSync(join(home, "calls"), "");
    service(first);
    expect(calls()).not.toContain("curl");
  });

  test("a download that is not the release ends with the reason and leaves only that", () => {
    handOver(first);
    writeFileSync(join(home, "archive"), "something else");
    expect(service(first).status).toBe(0);
    expect(calls().match(/^curl$/gm)).toHaveLength(1);
    expect(lines()).toEqual([
      "update=none",
      `result=failed ${version} The download did not match the checksum this app carries. Nothing was installed.`,
    ]);
    expect(readdirSync(program())).toEqual([".update-result"]);
    expect(existsSync(unitFile())).toBe(false);
  });

  test("files that were cut off or hold more never break the lines of a probe", () => {
    handOver(first);
    writeFileSync(join(job(first), "state"), "wa");
    writeFileSync(join(program(), ".update-result"), "failed 1.0.0 One\ntwo\nthree");
    expect(lines()).toEqual([`update=${first} person wa ${version}`, "result=failed 1.0.0 One"]);
    expect(run(probeScript).stdout).not.toContain("two");
    writeFileSync(join(job(first), "state"), "");
    writeFileSync(join(program(), ".update-result"), "");
    expect(lines()).toEqual([`update=${first} person download ${version}`, "result=none"]);
  });

  test("a download that fails is tried three times", () => {
    handOver(first);
    script("curl", `echo curl >> "${home}/calls"\necho 'curl: (6) No such host' >&2\nexit 6`);
    service(first);
    expect(calls().match(/^curl$/gm)).toHaveLength(3);
    expect(lines()[1]).toBe(`result=failed ${version} curl: (6) No such host`);
  });

  test("an update that stops again and again gives up", () => {
    handOver(first);
    for (let start = 0; start < 5; start++) service(first);
    expect(lines()[0]).toBe(`update=${first} person download ${version}`);
    service(first);
    expect(lines()).toEqual([
      "update=none",
      `result=failed ${version} The update stopped again and again.`,
    ]);
  });

  test("a handover that finishes copying second cannot replace the winner", () => {
    const bundle = join(home, "made", serverReleaseFileName(version, "x64").slice(0, -7));
    script("winner", handOverScript(release, "x64", second, { by: "person", now: false }));
    script("cp", 'winner > "$HOME/won" || exit 1\nexec /bin/cp "$@"');
    const loser = handOver(first, { bundle });
    expect(readFileSync(join(home, "won"), "utf8")).toBe("HANDED\n");
    expect(loser).toMatchObject({ status: updateCodes.changed, stdout: "CHANGED\n" });
    expect(lines()[0]).toContain(second);
    expect(readFileSync(unitFile(), "utf8")).toContain(job(second));
    expect(existsSync(job(first))).toBe(false);
    expect(existsSync(join(program(), `.stage-${first}`))).toBe(false);
  });

  test("a second publication cannot start while the first is linking its job", () => {
    script("other", handOverScript(release, "x64", second, { by: "person", now: false }));
    script(
      "ln",
      `if [ "$2" = ".update-${first}" ]; then other > "$HOME/other"; fi
exec /bin/ln "$@"`,
    );
    expect(handOver(first).status).toBe(0);
    expect(readFileSync(join(home, "other"), "utf8")).toBe("CHANGED\n");
    expect(lines()[0]).toContain(first);
    expect(existsSync(job(second))).toBe(false);
  });

  test("an app that does not know of an update leaves it alone", () => {
    handOver(first);
    expect(handOver(second)).toMatchObject({ status: updateCodes.changed, stdout: "CHANGED\n" });
    expect(lines()[0]).toContain(first);
    expect(existsSync(job(second))).toBe(false);
    expect(handOver(second, { replaces: "ffffffffffff" }).status).toBe(updateCodes.changed);
  });

  test("an update that waits is replaced by an app that knows it, unless its install began", () => {
    handOver(first);
    expect(handOver(second, { replaces: first, by: "itself", now: true }).status).toBe(0);
    expect(lines()[0]).toBe(`update=${second} itself download ${version}`);
    expect(existsSync(job(first))).toBe(false);
    expect(existsSync(join(job(second), "now"))).toBe(true);
    symlinkSync("install", join(job(second), "verdict"));
    expect(handOver(first, { replaces: second }).status).toBe(updateCodes.changed);
    expect(lines()[0]).toContain(second);
  });

  test("a service manager that refuses leaves nothing, and the app has to stay", () => {
    writeFileSync(join(home, "refuse"), "");
    expect(handOver(first).status).toBe(updateCodes.notTaken);
    expect(readdirSync(program())).toEqual([]);
    expect(existsSync(unitFile())).toBe(false);
  });

  test("a replacement cannot publish while cancellation stops the service", () => {
    expect(handOver(first).status).toBe(0);
    script(
      "replace",
      handOverScript(release, "x64", second, { by: "person", now: false, replaces: first }),
    );
    script("systemctl", 'if [ "$2" = stop ]; then replace > "$HOME/reply"; fi\nexit 0');
    expect(run(cancelUpdateScript(first)).status).toBe(0);
    expect(readFileSync(join(home, "reply"), "utf8")).toBe("CHANGED\n");
    expect(lines()[0]).toBe("update=none");
    expect(existsSync(job(second))).toBe(false);
  });

  test("any app can cancel an update, once, and only before its install", () => {
    handOver(first);
    service(first);
    expect(run(cancelUpdateScript(second)).status).toBe(updateCodes.changed);
    expect(run(cancelUpdateScript(first))).toMatchObject({ status: 0, stdout: "CANCELLED\n" });
    expect(lines()).toEqual(["update=none", `result=cancelled ${version}`]);
    expect(readdirSync(program())).toEqual([".update-result"]);
    expect(existsSync(unitFile())).toBe(false);
    expect(run(cancelUpdateScript(first)).status).toBe(updateCodes.changed);
    handOver(second);
    symlinkSync("install", join(job(second), "verdict"));
    expect(run(cancelUpdateScript(second)).status).toBe(updateCodes.tooLate);
    expect(readlinkSync(join(job(second), "verdict"))).toBe("install");
  });

  test("any app can say not to wait", () => {
    handOver(first);
    expect(run(hurryUpdateScript(second)).status).toBe(updateCodes.changed);
    expect(run(hurryUpdateScript(first))).toMatchObject({ status: 0, stdout: "HURRIED\n" });
    expect(existsSync(join(job(first), "now"))).toBe(true);
  });
});

test("the scripts take only checked values", () => {
  for (const bad of ["", "0123456789a", "0123456789abc", "$(touch x)abc", "0123456789a'"]) {
    expect(() => cancelUpdateScript(bad)).toThrow(SetupError);
    expect(() => hurryUpdateScript(bad)).toThrow(SetupError);
    const options = { by: "person", now: false } as const;
    expect(() => handOverScript(release, "x64", bad, options)).toThrow(SetupError);
    expect(() =>
      handOverScript(release, "x64", first, { ...options, replaces: bad || "x" }),
    ).toThrow(SetupError);
  }
});
