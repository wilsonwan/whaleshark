import { once } from "node:events";
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { errorCode } from "@whaleshark/protocol";
import { afterEach, describe, expect, test, vi } from "vite-plus/test";
import {
  expectNoneOf,
  failure,
  useHarness,
  type Harness,
  type HarnessOptions,
} from "./files-test-support.ts";
import { maxRunningGit } from "./git-run.ts";
import { initRepository, pathWith, writeGitWrapper } from "./git-test-support.ts";
import { MethodError } from "./method-error.ts";
import { endProcessesWith } from "./test-processes.ts";
import { searchTimedOutMessage } from "./files-search.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const superseded = () => new MethodError(errorCode.superseded, "A newer search replaced this one.");

const bins: string[] = [];

afterEach(async () => {
  for (const bin of bins.splice(0)) await endProcessesWith(bin);
});

function holding(...holds: ("grep" | "rev-parse")[]): HarnessOptions {
  return {
    clock: "fake",
    environment: (base, root) => {
      const bin = join(root, "bin");
      bins.push(bin);
      const script = holds
        .map(
          (command) =>
            `case "$*" in *" ${command} "*) echo $$ | tee '${bin}/${command}.pid' > '${bin}/${command}-'$$'.pid'; sleep 600 & echo $! > '${bin}/${command}-child.pid'; wait;; esac`,
        )
        .join("\n");
      writeGitWrapper(bin, base, script);
      return { ...base, PATH: pathWith(base, bin) };
    },
  };
}

const pidFile = (h: Harness, name: string) => join(h.root, "bin", name);

async function readPid(path: string, signal: AbortSignal): Promise<number> {
  const watcher = watch(dirname(path));
  try {
    for (;;) {
      const pid = existsSync(path) ? readFileSync(path, "utf8") : "";
      if (pid.endsWith("\n")) return Number(pid);
      await once(watcher, "change", { signal });
    }
  } finally {
    watcher.close();
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function gone(signal: AbortSignal, ...pids: number[]): Promise<void> {
  while (pids.some(alive)) await setImmediate(undefined, { signal });
  expect(pids.filter(alive)).toEqual([]);
}

function repository(h: Harness): void {
  initRepository(h.baseEnv, h.project);
  h.write("a.txt", "needle\n");
}

test("search stops Git at the first eligible line beyond 2,000", async () => {
  const h = harness({
    environment: (base, root) => {
      const bin = join(root, "bin");
      writeGitWrapper(
        bin,
        base,
        `case "$*" in *" grep "*)
          "$real" "$@"
          sleep 2
          touch '${bin}/remainder'
          head -c 1048576 /dev/zero
          exit 0;;
        esac`,
      );
      return { ...base, PATH: pathWith(base, bin) };
    },
  });
  initRepository(h.baseEnv, h.project);
  for (let i = 0; i < 20; i++) h.write(`file-${i}`, "needle\n".repeat(101));
  h.write("last", "needle\n");
  const found = await h.search("needle");
  expect(existsSync(join(h.root, "bin", "remainder"))).toBe(false);
  expect(found.complete).toBe(false);
  expect(found.files).toHaveLength(20);
  for (const file of found.files) {
    expect(file.lines).toHaveLength(100);
    expect(file.more).toBe(1);
  }
});

describe("the time limit of a search", () => {
  test("a Git that never ends gives timed_out with the search's message, and leaves no process", async ({
    signal,
  }) => {
    const h = harness(holding("grep"));
    repository(h);
    const search = h.search("needle");
    const settled = failure(search);
    const grep = await readPid(pidFile(h, "grep.pid"), signal);
    const child = await readPid(pidFile(h, "grep-child.pid"), signal);
    h.fakeClock!.advance(14_999);
    expect(alive(grep)).toBe(true);
    h.fakeClock!.advance(1);
    expect(await settled).toEqual({
      code: errorCode.timedOut,
      message:
        "The search took longer than 15 seconds. Search in a folder, or make the query longer.",
    });
    expect(searchTimedOutMessage).toBe(
      "The search took longer than 15 seconds. Search in a folder, or make the query longer.",
    );
    await gone(signal, grep, child);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toBe('files.search on project "p" failed with timed_out after 15000 ms');
    expect([h.files.running, h.files.waiting]).toEqual([0, 0]);
  });

  test("a Git that never answers its first command times out too", async ({ signal }) => {
    const h = harness(holding("rev-parse"));
    repository(h);
    const settled = failure(h.search("needle"));
    const held = await readPid(pidFile(h, "rev-parse.pid"), signal);
    h.fakeClock!.advance(15_000);
    expect((await settled).message).toBe(searchTimedOutMessage);
    await gone(signal, held);
    expect(existsSync(pidFile(h, "grep.pid"))).toBe(false);
  });

  test("a time limit the runner reports is given in the search's words", async () => {
    const h = harness({
      wrapGit: (run) => (command) =>
        command.args.includes("grep")
          ? Promise.reject(
              new MethodError(errorCode.timedOut, "Git did not answer within 15 seconds."),
            )
          : run(command),
    });
    repository(h);
    expect(await failure(h.search("needle"))).toEqual({
      code: errorCode.timedOut,
      message: searchTimedOutMessage,
    });
  });

  test("the limit is 15 seconds from the request, spent waiting or running", async ({ signal }) => {
    const h = harness(holding("grep"));
    repository(h);
    const settled = failure(h.search("needle"));
    const grep = await readPid(pidFile(h, "grep.pid"), signal);
    h.fakeClock!.advance(10_000);
    h.fakeClock!.advance(4_999);
    expect(h.logs).toEqual([]);
    h.fakeClock!.advance(1);
    expect((await settled).code).toBe(errorCode.timedOut);
    await gone(signal, grep);
  });
});

describe("a search that a newer one replaces", () => {
  test("a running search answers its signal's reason, and its process group is gone", async ({
    signal,
  }) => {
    const h = harness(holding("grep"));
    repository(h);
    const controller = new AbortController();
    const settled = h.rawSearch("needle", {}, controller.signal).catch((error: unknown) => error);
    const grep = await readPid(pidFile(h, "grep.pid"), signal);
    const child = await readPid(pidFile(h, "grep-child.pid"), signal);
    const reason = superseded();
    controller.abort(reason);
    expect(await settled).toBe(reason);
    await gone(signal, grep, child);
    expect([h.files.running, h.files.waiting]).toEqual([0, 0]);
    expect(h.logs).toEqual([]);
  });

  test("a search ended while Git answers its first command starts no grep", async ({ signal }) => {
    const h = harness(holding("rev-parse"));
    repository(h);
    const controller = new AbortController();
    const settled = h.rawSearch("needle", {}, controller.signal).catch((error: unknown) => error);
    const held = await readPid(pidFile(h, "rev-parse.pid"), signal);
    const reason = superseded();
    controller.abort(reason);
    expect(await settled).toBe(reason);
    await gone(signal, held);
    expect(existsSync(pidFile(h, "grep.pid"))).toBe(false);
    expect(h.gitRuns.count).toBe(1);
    expect(h.logs).toEqual([]);
  });

  test("a search whose signal is aborted already starts nothing", async () => {
    const h = harness();
    repository(h);
    const controller = new AbortController();
    const reason = superseded();
    controller.abort(reason);
    expect(
      await h.rawSearch("needle", {}, controller.signal).catch((error: unknown) => error),
    ).toBe(reason);
    expect(h.gitRuns.count).toBe(0);
    expect([h.files.running, h.files.waiting]).toEqual([0, 0]);
    expect(h.logs).toEqual([]);
  });

  test("a search waiting for a place leaves the queue, answers the reason and never starts", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const h = harness({ folderGate: gate });
    repository(h);
    const running = Array.from({ length: 8 }, () => h.rawRead("a.txt"));
    expect(h.files.running).toBe(8);
    const controller = new AbortController();
    const waiting = h.rawSearch("needle", {}, controller.signal).catch((error: unknown) => error);
    expect(h.files.waiting).toBe(1);
    const reason = superseded();
    controller.abort(reason);
    expect(await waiting).toBe(reason);
    expect(h.files.waiting).toBe(0);
    open();
    await Promise.all(running);
    expect(h.gitRuns.count).toBe(0);
    expect([h.files.running, h.files.waiting]).toEqual([0, 0]);
    expect(h.logs).toEqual([]);
  });

  test("an ended search does not hold the place of the call after it", async () => {
    let open!: () => void;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const h = harness({ folderGate: gate });
    repository(h);
    const running = Array.from({ length: 8 }, () => h.rawRead("a.txt"));
    expect(h.files.running).toBe(8);
    const controller = new AbortController();
    const waiting = h.rawSearch("needle", {}, controller.signal).catch((error: unknown) => error);
    const next = h.rawRead("a.txt");
    controller.abort(superseded());
    await waiting;
    open();
    await Promise.all(running);
    expect((await next).size).toBe(7);
  });

  test("an error that is not a refusal fails the search as internal, and is logged", async ({
    signal,
  }) => {
    const h = harness(holding("grep"));
    repository(h);
    const controller = new AbortController();
    const settled = h.rawSearch("needle", {}, controller.signal).catch((error: unknown) => error);
    await readPid(pidFile(h, "grep.pid"), signal);
    const reason = new Error("not a refusal");
    controller.abort(reason);
    expect(await settled).toBe(reason);
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatch(/^files\.search on project "p" failed with internal after \d+ ms$/);
  });

  test("a search holds its place only while it opens the folder, not while Git runs", async () => {
    const controllers = Array.from({ length: maxRunningGit }, () => new AbortController());
    let ready!: () => void;
    const allGreps = new Promise<void>((resolve) => {
      ready = resolve;
    });
    let greps = 0;
    const h = harness({
      ...holding("grep"),
      wrapGit: (run) => (command) => {
        if (command.args.includes("grep") && ++greps === controllers.length) ready();
        return run(command);
      },
    });
    repository(h);
    const searches = controllers.map((controller) => h.rawSearch("needle", {}, controller.signal));
    await Promise.race([allGreps, Promise.all(searches)]);
    expect(h.gitRuns.count).toBe(searches.length * 2);
    expect([h.files.running, h.files.waiting]).toEqual([0, 0]);
    expect((await h.read("a.txt")).size).toBe(7);
    for (const controller of controllers) controller.abort(superseded());
    for (const settled of await Promise.allSettled(searches))
      expect(settled).toMatchObject({ reason: expect.any(MethodError) });
  });
});

describe("what Git answers to the question of where the folder is", () => {
  function answering(script: string): HarnessOptions {
    return {
      environment: (base, root) => {
        const bin = join(root, "bin");
        writeGitWrapper(bin, base, `case "$*" in *" rev-parse "*) ${script}; exit 0;; esac`);
        return { ...base, PATH: pathWith(base, bin) };
      },
    };
  }

  const refused = { code: errorCode.gitFailed, message: "Git could not search this folder." };

  test("an answer that is neither true nor false is git_failed", async () => {
    const h = harness(answering("echo maybe"));
    repository(h);
    expect(await failure(h.search("needle"))).toEqual(refused);
  });

  test("an answer of more than 64 KiB is git_failed, not a prefix that nothing starts with", async () => {
    const h = harness(answering("echo true; head -c 70000 /dev/zero | tr '\\0' a; echo"));
    repository(h);
    expect(await failure(h.search("needle"))).toEqual(refused);
  });

  test("an answer of a prefix that no path starts with finds nothing", async () => {
    const h = harness(answering("echo true; echo elsewhere/"));
    repository(h);
    expect(await h.search("needle")).toEqual({ files: [], complete: true, skipped: 0 });
  });
});

describe("what a search logs", () => {
  test("a failure gives one line with the method, the target, the code and the time, and nothing it was given", async () => {
    const h = harness();
    repository(h);
    h.mkdir("secretfolder");
    await failure(h.search("needle-in-secret", { path: "secretfolder/nothing-here" }));
    await failure(h.search("(secretquery", { regex: true, path: "secretfolder" }));
    await failure(h.search("needle", { id: "someone-elses-id" }));
    expect(h.logs).toHaveLength(3);
    expect(h.logs[0]).toMatch(/^files\.search on project "p" failed with not_found after \d+ ms$/);
    expect(h.logs[1]).toMatch(
      /^files\.search on project "p" failed with invalid_params after \d+ ms$/,
    );
    expect(h.logs[2]).toMatch(
      /^files\.search on project "someone-elses-id" failed with not_found after \d+ ms$/,
    );
    expect(
      expectNoneOf(h.logs.slice(0, 2), [
        "secret",
        "needle",
        "nothing-here",
        h.root,
        h.project,
        "(",
      ]),
    ).toEqual([]);
  });

  test("a search that works logs nothing", async () => {
    const h = harness();
    repository(h);
    await h.search("needle");
    await h.search("absent");
    expect(h.logs).toEqual([]);
  });
});
