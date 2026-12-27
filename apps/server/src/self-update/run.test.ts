import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:net";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { installBundle } from "../bundle/install.ts";
import { makeBundle, setUpFakeService, type FakeService } from "../bundle/test-bundle.ts";
import { applicationId } from "../database.ts";
import { runRollback } from "../rollback.ts";
import { programDir, unitDir } from "../service.ts";
import { listenFakeServer, temporaryFolder } from "../test-support.ts";
import { forgetUpdates, JobFiles, readJob, readResult, updateUnitName } from "./job.ts";
import { runUpdate, type UpdateParts, type UpdateTimes } from "./run.ts";
import type { Work } from "./work.ts";

const run = "0123456789ab";
const from = "1.0.0";
const to = "2.0.0";
const times: UpdateTimes = {
  lookMs: 1000,
  quietMs: 60_000,
  stoppedMs: 10_000,
  silentMs: 300_000,
  startMs: 30_000,
  steadyMs: 1000,
  backMs: 30_000,
};
const idle: Work = { kind: "idle", version: from, updateByItself: true };
const busy: Work = { kind: "busy", version: from, updateByItself: true };

let root: string;
let removeRoot: () => Promise<void>;
let fake: FakeService;
let server: Server;
let clock: number;
let log: string[];
/** Versions whose server never starts. */
let broken: string[];

const program = () => programDir(fake.context);
const dir = () => join(program(), `.update-${run}`);
const installed = () => readlinkSync(join(program(), "current"));

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  fake = setUpFakeService(root);
  clock = 0;
  log = [];
  broken = [];
  installBundle(fake.context, makeBundle(join(root, "first"), { version: from, database: 1 }));
  server = await listenFakeServer(join(root, "s"), 1, () =>
    broken.includes(installed()) ? "0.0.0" : installed(),
  );
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await removeRoot();
});

function handOver(by = "person", version = to) {
  mkdirSync(dir(), { mode: 0o700 });
  writeFileSync(join(dir(), "job"), `${version} ${by}\n`);
  symlinkSync(`.update-${run}`, join(program(), ".update"));
  const unit = join(unitDir(fake.context), updateUnitName);
  mkdirSync(dirname(unit), { recursive: true });
  writeFileSync(unit, "[Service]\n");
}

/** Each look takes the next of `looks`, and the last one for good. */
function update(looks: (Work | (() => Work | Promise<Work>))[], version = to) {
  const stage = join(program(), `.stage-${run}`, "bundle");
  const bundle = makeBundle(stage, { version, database: 1 });
  let looked = 0;
  const parts: UpdateParts = {
    context: fake.context,
    job: readJob(dir()),
    bundle,
    entry: join(stage, "lib", "main.js"),
    socketPath: join(root, "s"),
    work: {
      look: () => {
        const next = looks[Math.min(looked++, looks.length - 1)]!;
        return Promise.resolve(typeof next === "function" ? next() : next);
      },
      close: () => {},
    },
    times,
    now: () => clock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    log: (line) => log.push(line),
  };
  return runUpdate(parts).then(() => looked);
}

function expectNothingLeft() {
  const left = readdirSync(program()).filter((name) => /^\.(update|stage)/.test(name));
  expect(left.filter((name) => name !== ".update-result")).toEqual([]);
  expect(existsSync(join(unitDir(fake.context), updateUnitName))).toBe(false);
}

const result = () => readResult(fake.context);

test("an idle server is updated at once and only the result stays", async () => {
  handOver();
  await update([idle]);
  expect(installed()).toBe(to);
  expect(clock).toBeLessThan(times.quietMs);
  expect(result()).toEqual({ outcome: "done", version: to, problem: "" });
  expectNothingLeft();
  expect(fake.takeCalls()).toContain(`systemctl --user disable ${updateUnitName}`);
});

test("a result that cannot be written is logged, and the update still leaves nothing", async () => {
  handOver();
  mkdirSync(join(program(), ".update-result", "taken"), { recursive: true });
  const logged = await update([idle]).then(() => log);
  expect(installed()).toBe(to);
  expect(logged.at(-1)).toMatch(/^The result of the update could not be written: /);
  expectNothingLeft();
});

test("a busy server updates on the first confirmed idle reading", async () => {
  handOver();
  const looks: Work[] = [busy, busy, idle, busy, idle];
  expect(await update(looks)).toBe(6);
  expect(installed()).toBe(to);
  expect(clock).toBe(2 * times.lookMs + times.steadyMs);
});

test("an update that began by itself waits a quiet minute even when nothing runs", async () => {
  handOver("itself");
  await update([idle]);
  expect(installed()).toBe(to);
  expect(clock).toBeGreaterThanOrEqual(times.quietMs);
});

test.each(["person", "itself"])(
  "%s waits through a long step even at the final check",
  async (by) => {
    handOver(by);
    const step: Work = { ...idle, midStep: true };
    const before = by === "person" ? 1 : 61;
    const looks = await update([
      ...Array<Work>(before).fill(idle),
      ...Array<Work>(80).fill(step),
      idle,
    ]);
    expect(looks).toBe(before + 80 + (by === "person" ? 2 : 61));
    expect(installed()).toBe(to);
  },
);

test("work that begins right before the switch puts the update back to waiting", async () => {
  handOver();
  let atLastLook = "";
  await update([
    idle,
    () => {
      atLastLook = installed();
      return busy;
    },
    busy,
    idle,
  ]);
  expect(atLastLook).toBe(from);
  expect(clock).toBe(times.lookMs + times.steadyMs);
  expect(result()?.outcome).toBe("done");
});

test("Update now ends the wait", async () => {
  handOver();
  await update([
    busy,
    () => {
      writeFileSync(join(dir(), "now"), "");
      return busy;
    },
    busy,
  ]);
  expect(clock).toBeLessThan(times.quietMs);
  expect(result()?.outcome).toBe("done");
});

const cancel = () => symlinkSync("cancel", join(dir(), "verdict"));

test("manual rollback waits for cancellation during the quiet minute", async () => {
  const middle = "1.5.0";
  installBundle(fake.context, makeBundle(join(root, "middle"), { version: middle, database: 1 }));
  const rollback = () =>
    runRollback(join(program(), middle, "lib", "main.js"), fake.context, {
      dryRun: false,
      json: true,
    });
  handOver("itself");
  fake.takeCalls();
  const quiet = { ...idle, version: middle };
  await update([
    quiet,
    async () => {
      expect(await rollback()).not.toBe(0);
      expect(fake.err.at(-1)).toContain("Cancel");
      expect(fake.takeCalls().join("\n")).not.toContain(" stop ");
      expect(installed()).toBe(middle);
      cancel();
      return quiet;
    },
  ]);
  expect(result()?.outcome).toBe("cancelled");
  expect(await rollback()).toBe(0);
  clock += times.quietMs;
  expect(installed()).toBe(from);
  expect(result()).toEqual({ outcome: "cancelled", version: to, problem: "" });
});

test("Cancel ends the wait and leaves the server as it is", async () => {
  handOver();
  fake.takeCalls();
  await update([
    () => {
      cancel();
      return busy;
    },
  ]);
  expect(installed()).toBe(from);
  expect(result()?.outcome).toBe("cancelled");
  expect(fake.takeCalls().join("\n")).not.toContain("restart");
  expectNothingLeft();
});

test("Cancel wins when it comes just before the install", async () => {
  handOver();
  await update([
    idle,
    () => {
      cancel();
      return idle;
    },
  ]);
  expect(installed()).toBe(from);
  expect(result()?.outcome).toBe("cancelled");
});

test("an install that began cannot be cancelled", async () => {
  handOver();
  await update([idle]);
  expect(result()?.outcome).toBe("done");
  handOver("person", "3.0.0");
  const files = new JobFiles(fake.context, readJob(dir()));
  expect(files.claimInstall()).toBe(true);
  expect(cancel).toThrow("EEXIST");
});

test("turning the setting off ends only an update that began by itself", async () => {
  const off: Work = { ...busy, updateByItself: false };
  handOver("itself");
  await update([busy, off]);
  expect(installed()).toBe(from);
  expect(result()).toBeUndefined();
  expectNothingLeft();
  handOver("person");
  await update([off, { ...idle, updateByItself: false }]);
  expect(installed()).toBe(to);
});

test("a server without the setting does not count as off", async () => {
  handOver("itself");
  await update([{ ...idle, updateByItself: undefined }]);
  expect(installed()).toBe(to);
});

test("a stopped server is updated after a moment", async () => {
  handOver();
  await update([{ kind: "stopped" }]);
  expect(clock).toBeGreaterThanOrEqual(times.stoppedMs);
  expect(result()?.outcome).toBe("done");
});

test("a server that stopped answering ends the wait with a failure", async () => {
  handOver();
  await update([{ kind: "silent" }]);
  expect(clock).toBeGreaterThanOrEqual(times.silentMs);
  expect(installed()).toBe(from);
  expect(result()).toMatchObject({
    outcome: "failed",
    problem: "The server there does not answer.",
  });
  expectNothingLeft();
});

test("a server that is silent for a moment only delays the update", async () => {
  handOver();
  await update([{ kind: "silent" }, { kind: "silent" }, idle]);
  expect(result()?.outcome).toBe("done");
});

test("a server that cannot say whether something runs is left alone, unless a person said now", async () => {
  handOver();
  await update([{ kind: "incompatible" }]);
  expect(installed()).toBe(from);
  expect(result()?.outcome).toBe("failed");
  handOver();
  writeFileSync(join(dir(), "now"), "");
  await update([{ kind: "incompatible" }]);
  expect(installed()).toBe(to);
});

test("a version that is not newer than the installed one is dropped", async () => {
  installBundle(fake.context, makeBundle(join(root, "third"), { version: "3.0.0" }));
  handOver();
  await update([idle]);
  expect(installed()).toBe("3.0.0");
  expect(result()).toBeUndefined();
  expectNothingLeft();
});

test("a new server that does not answer is taken back to the exact version before", async () => {
  mkdirSync(join(program(), "1.5.0"));
  makeBundle(join(program(), "1.5.0"), { version: "1.5.0", database: 1 });
  broken = [to];
  handOver();
  await update([idle]);
  expect(installed()).toBe(from);
  expect(result()).toEqual({
    outcome: "failed",
    version: to,
    problem: `Server ${to} did not answer after its start. It went back to ${from}.`,
  });
  expectNothingLeft();
});

test("a way back that is refused says so, and names the version that failed", async () => {
  mkdirSync(join(fake.context.home, ".whaleshark"), { recursive: true, mode: 0o700 });
  const database = new DatabaseSync(join(fake.context.home, ".whaleshark", "server.db"));
  database.exec(`PRAGMA application_id = ${applicationId}; PRAGMA user_version = 2`);
  database.close();
  broken = [to];
  handOver();
  await update([idle]);
  expect(installed()).toBe(to);
  expect(result()).toEqual({
    outcome: "failed",
    version: to,
    problem: `Server ${to} did not answer after its start. It could not go back to ${from}. No backup from before the database changed is kept, so ${from} cannot open it. Install the next version when there is one.`,
  });
  expectNothingLeft();
});

test("a new server that keeps stopping is taken back without waiting for the longest start", async () => {
  writeFileSync(
    join(fake.fakeDir, "bin", "systemctl"),
    `#!/bin/sh
case "$*:$(readlink "$XDG_DATA_HOME/whaleshark/server/current")" in
  *ActiveState*:${to}) echo failed ;;
  *ActiveState*) echo active ;;
esac
`,
  );
  handOver();
  await update([idle]);
  expect(clock).toBeLessThan(times.startMs);
  expect(installed()).toBe(from);
  expect(result()?.problem).toContain("stopped right after its start");
});

test("an update cut off after its install goes on with the check", async () => {
  handOver();
  const files = new JobFiles(fake.context, readJob(dir()));
  files.from = from;
  files.claimInstall();
  installBundle(fake.context, makeBundle(join(root, "second"), { version: to, database: 1 }));
  expect(await update([busy])).toBe(0);
  expect(result()?.outcome).toBe("done");
});

test("an update cut off before its install waits again, and can be cancelled again", async () => {
  handOver();
  new JobFiles(fake.context, readJob(dir())).claimInstall();
  await update([
    () => {
      cancel();
      return busy;
    },
  ]);
  expect(installed()).toBe(from);
  expect(result()?.outcome).toBe("cancelled");
});

test("a way back that was cut off goes on", async () => {
  handOver();
  const files = new JobFiles(fake.context, readJob(dir()));
  files.from = from;
  files.claimInstall();
  installBundle(fake.context, makeBundle(join(root, "second"), { version: to, database: 1 }));
  files.undoing = "It crashed.";
  await update([idle]);
  expect(installed()).toBe(from);
  expect(result()?.problem).toBe(`It crashed. It went back to ${from}.`);
});

test("an update that another one replaced does nothing", async () => {
  handOver();
  const link = join(program(), ".update");
  const job = readJob(dir());
  rmSync(link);
  symlinkSync(".update-ffffffffffff", link);
  expect(job.version).toBe(to);
  expect(await update([idle])).toBe(0);
  expect(installed()).toBe(from);
  expect(readlinkSync(link)).toBe(".update-ffffffffffff");
});

test("removing the server also stops and removes a waiting update and its result", () => {
  handOver();
  writeFileSync(join(program(), ".update-result"), `failed ${to} It broke.\n`);
  forgetUpdates(fake.context);
  expectNothingLeft();
  expect(result()).toBeUndefined();
  expect(fake.takeCalls()).toContain(`systemctl --user stop ${updateUnitName}`);
  forgetUpdates(fake.context);
  expect(fake.takeCalls()).toEqual([]);
});

test("a problem stays one line that the scripts can print", async () => {
  handOver();
  const files = new JobFiles(fake.context, readJob(dir()));
  files.undoing = "One\nTwo \u202e" + "x".repeat(400);
  await update([idle]);
  const line = readFileSync(join(program(), ".update-result"), "utf8");
  expect(line.trimEnd()).toMatch(/^failed 2\.0\.0 One Two x[\x20-\x7e]*$/);
  expect(line.length).toBeLessThan(450);
});
