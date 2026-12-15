import {
  existsSync,
  readFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { piAdapter } from "./pi.ts";
import { installedPi, piArguments, piVersion } from "./pi-program.ts";
import { TestClock } from "./test-sessions.ts";
import { piStandIn } from "./test-setups.ts";
import { withTimeout } from "./test-support.ts";

let home: string;
let settings: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pi-"));
  settings = join(home, ".pi/agent/settings.json");
  mkdirSync(join(home, ".pi/agent/bin"), { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("each lookup searches PATH and both installer folders in order without resolving links", () => {
  const env = { HOME: home, PATH: home };
  expect(installedPi(env)).toBeUndefined();
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  for (const file of [".pi/agent/bin/pi", ".local/bin/pi", "pi"]) {
    const command = join(home, file);
    symlinkSync(process.execPath, command);
    expect(installedPi(env)).toEqual({ command, args: [] });
  }
});

test("only untrusted projects pin the store, respecting the environment then user setting", () => {
  const env = { HOME: home, PI_CODING_AGENT_DIR: home };
  const args = (trusted = false, reference?: string) => piArguments({ trusted, reference, env });
  expect(args(true)).toEqual(["--mode", "rpc", "--approve"]);
  expect(args(true, "id")).toEqual(["--mode", "rpc", "--approve", "--session", "id"]);
  const base = ["--mode", "rpc", "--no-approve", "--no-context-files", "--session-dir"];
  const file = join(home, "settings.json");
  const fallback = [...base, join(home, "sessions")];
  expect(args()).toEqual(fallback);
  writeFileSync(file, "{");
  expect(args()).toEqual(fallback);
  const valid = '{"sessionDir":"mine"}';
  writeFileSync(file, valid.padEnd(1024 * 1024));
  expect(args(false, "id")).toEqual([...base, "mine", "--session", "id"]);
  expect(
    piArguments({
      env: { ...env, PI_CODING_AGENT_SESSION_DIR: "forced" },
      trusted: false,
      reference: undefined,
    }),
  ).toEqual([...base, "forced"]);
  writeFileSync(file, valid.padEnd(1024 * 1024 + 1));
  expect(args()).toEqual(fallback);
  rmSync(file);
  mkdirSync(file);
  expect(args()).toEqual(fallback);
  expect(piArguments({ env: { HOME: home }, trusted: false, reference: undefined })).toEqual([
    ...base,
    join(home, ".pi/agent/sessions"),
  ]);
});

function check(version = "1.10.0", code = 0, clock = new TestClock()) {
  return piAdapter(() => piStandIn(version, code), clock).check({
    env: { HOME: home },
    signal: new AbortController().signal,
  });
}

test("check distinguishes missing, unreadable, outdated and supported versions", async () => {
  const clock = new TestClock();
  expect(await piVersion(undefined, { HOME: home }, clock)).toMatchObject({
    state: "missing",
    message: expect.stringContaining("send the message again"),
  });
  expect(await check("unreadable")).toMatchObject({
    state: "unknown",
    version: null,
    message: expect.stringContaining("read the version"),
  });
  expect(await check("1.8.0")).toMatchObject({
    state: "outdated",
    version: "1.8.0",
    message: expect.stringContaining("1.10.0"),
  });
  expect(await check("1.10.1")).toEqual({ state: "ready", version: "1.10.1" });
});

test("missing, oversized and invalid providers skip the sign-in check", async () => {
  for (const name of ["", "bad provider", "a".repeat(65), "a\n", "foo/bar"]) {
    writeFileSync(settings, JSON.stringify({ defaultProvider: name }));
    expect((await check(undefined, 1)).state).toBe("ready");
  }
  const data = '{"defaultProvider":"example","unused":"🦈"}';
  writeFileSync(settings, data + " ".repeat(1024 * 1024 - Buffer.byteLength(data) + 1));
  expect((await check(undefined, 1)).state).toBe("ready");
  writeFileSync(settings, data + " ".repeat(1024 * 1024 - Buffer.byteLength(data)));
  expect((await check(undefined, 1)).state).toBe("signed-out");
  writeFileSync(settings, JSON.stringify({ defaultProvider: "a".repeat(64) }));
  expect((await check()).state).toBe("unknown");
});

test.each([
  [0, "ready"],
  [1, "signed-out"],
  [2, "signed-out"],
  [3, "unknown"],
] as const)("auth check exit %i gives %s", async (code, state) => {
  writeFileSync(settings, '{"defaultProvider":"example"}');
  const reply = await check("1.10.0", code);
  expect(reply).toMatchObject({ state, version: "1.10.0" });
  if (state === "signed-out")
    expect(reply).toHaveProperty(
      "message",
      "Pi is not signed in to example, its default provider. Sign in with Pi in a terminal, then check again.",
    );
  expect(JSON.stringify(reply)).not.toContain("synthetic-private");
});

test("the version and provider finish within the shared ten seconds", async () => {
  const clock = new TestClock();
  const hanging = check("hang", 0, clock);
  expect(clock.pending).toBe(1);
  clock.advance(8999);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  expect(await hanging).toMatchObject({ state: "unknown", version: null });
  writeFileSync(settings, '{"defaultProvider":"example"}');
  let started!: () => void;
  const auth = new Promise<void>((resolve) => {
    started = resolve;
  });
  let calls = 0;
  class Watch extends TestClock {
    override setTimeout(fn: () => void, ms: number) {
      if (++calls === 2) started();
      return super.setTimeout(fn, ms);
    }
  }
  const watch = new Watch();
  const result = check("1.10.0", -1, watch);
  watch.advance(7000);
  await withTimeout(auth, 3000, "auth check");
  watch.advance(1999);
  expect(watch.pending).toBe(1);
  watch.advance(1);
  expect(await result).toMatchObject({
    state: "unknown",
    version: "1.10.0",
    message: expect.stringContaining("pi auth check"),
  });
  expect(watch.pending).toBe(0);
});

test("opening has ten seconds to check the version and gives instructions for resending", async () => {
  const clock = new TestClock();
  const env = { HOME: home };
  const hanging = piVersion(piStandIn("hang"), env, clock);
  clock.advance(9999);
  expect(clock.pending).toBe(1);
  clock.advance(1);
  expect(await hanging).toMatchObject({
    state: "unknown",
    message: expect.stringContaining("send the message again"),
  });
  expect(await piVersion(piStandIn("1.8.0"), env, clock)).toMatchObject({
    state: "outdated",
    message: expect.stringContaining("send the message again"),
  });
});

test("an option cannot be passed as a provider", async () => {
  writeFileSync(settings, JSON.stringify({ defaultProvider: "--credentials" }));
  expect((await check()).state).toBe("ready");
});

test("an option cannot be passed as a session id", () => {
  expect(() => piArguments({ env: { HOME: home }, trusted: true, reference: "-x" })).toThrow(
    /session/i,
  );
});

test("the first kill at the EOF deadline targets the entire Pi group", async () => {
  let pid = 0;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  const session = await piAdapter(() => piStandIn()).open({
    folder: home,
    sessionId: "test",
    trusted: true,
    mode: "full-access",
    model: null,
    thinkingLevel: null,
    reference: undefined,
    env: { HOME: home },
    processes: {
      add: (id) => {
        pid = id;
      },
      remove: () => {},
    },
    report: (event) => {
      if (event.type === "turn-ended") end();
    },
    rawLog: () => {},
    log: () => {},
    drop: () => {},
  });
  const kill = vi.spyOn(process, "kill");
  try {
    await session.startTurn("stubborn", []);
    await withTimeout(ended, 5000, "Pi to settle");
    await session.close();
    expect(kill.mock.calls.find(([target]) => Math.abs(target) === pid)).toEqual([-pid, "SIGKILL"]);
  } finally {
    kill.mockRestore();
    await session.close();
  }
}, 12000);

test("each listed model has the level Pi starts it with, its own or the usual one within its range", async () => {
  const pi = piAdapter(() => piStandIn(undefined, 0, "levels"));
  const models = await pi.listModels({
    env: { HOME: home },
    signal: new AbortController().signal,
  });
  expect(models.map((model) => [model.id, model.default, model.defaultThinkingLevel])).toEqual([
    ["example/vision", true, "high"],
    ["other/reason/v2", false, "low"],
    ["example/plain", false, "off"],
    ["other/lofty", false, "high"],
  ]);
});

test("each listed model has its provider's name", async () => {
  const models = await piAdapter(() => piStandIn()).listModels({
    env: { HOME: home },
    signal: new AbortController().signal,
  });
  expect(models.map((model) => [model.id, model.provider])).toEqual([
    ["example/vision", "example"],
    ["other/reason/v2", "other"],
    ["example/plain", "example"],
  ]);
});

test("aborting a listing removes the working folder and ends the child", async () => {
  const controller = new AbortController();
  const pi = piAdapter(() => piStandIn("hang-listing"));
  const listing = pi.listModels({ env: { HOME: home }, signal: controller.signal });
  try {
    const trace = await vi.waitFor(
      () =>
        JSON.parse(readFileSync(join(home, "pi-listings"), "utf8")) as {
          folder: string;
          pid: number;
        },
      { timeout: 5000 },
    );
    expect(existsSync(trace.folder)).toBe(true);
    controller.abort();
    await expect(listing).rejects.toThrow();
    expect(existsSync(trace.folder)).toBe(false);
    expect(() => process.kill(trace.pid, 0)).toThrow();
  } finally {
    controller.abort();
    await listing.catch(() => {});
  }
});

test("Pi never receives an option in place of a model or level", () => {
  const open = { trusted: true, reference: undefined, env: { HOME: home } };
  expect(() => piArguments({ ...open, model: "-option/name" })).toThrow();
  expect(() => piArguments({ ...open, model: "ok/name", thinkingLevel: "-option" })).toThrow();
  expect(() => piArguments({ ...open, thinkingLevel: "x".repeat(33) })).toThrow();
});
