import { plainText } from "./clean-text.ts";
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
import { killGraceMs } from "./agent-process.ts";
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
  expect(
    piArguments({ trusted: true, reference: undefined, copyOf: { reference: "id" }, env }),
  ).toEqual(["--mode", "rpc", "--approve", "--fork", "id"]);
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
    clean: plainText,
    env: { HOME: home },
    signal: new AbortController().signal,
  });
}

test("check tells a missing Pi apart from a version it cannot read", async () => {
  expect(await piVersion(undefined, { HOME: home }, new TestClock())).toMatchObject({
    state: "missing",
    message: expect.stringContaining("send the message again"),
  });
  expect(await check("unreadable")).toMatchObject({
    state: "unknown",
    version: null,
    message: expect.stringContaining("read the version"),
  });
});

test("missing, oversized and invalid providers skip the sign-in check, and the models decide", async () => {
  const { state: missing, version } = await check(undefined, 1);
  expect([missing, version]).toEqual(["signed-out", "1.10.0"]);
  const unchecked = { state: "signed-out", message: "You are not signed in to Pi." };
  for (const name of ["bad provider", "a".repeat(65), "--credentials"]) {
    writeFileSync(settings, JSON.stringify({ defaultProvider: name }));
    expect(await check(undefined, 1)).toMatchObject(unchecked);
  }
  expect(await check(undefined, 0)).toEqual({ state: "ready", version: "1.10.0" });
  const data = '{"defaultProvider":"example","unused":"🦈"}';
  writeFileSync(settings, data + " ".repeat(1024 * 1024 - Buffer.byteLength(data) + 1));
  expect(await check(undefined, 1)).toMatchObject(unchecked);
  writeFileSync(settings, data + " ".repeat(1024 * 1024 - Buffer.byteLength(data)));
  expect(await check(undefined, 1)).toMatchObject({
    state: "signed-out",
    message: expect.stringContaining("example"),
  });
  writeFileSync(settings, JSON.stringify({ defaultProvider: "a".repeat(64) }));
  expect((await check()).state).toBe("unknown");
}, 30_000);

test("a failed auth check says which provider to sign in to", async () => {
  writeFileSync(settings, '{"defaultProvider":"example"}');
  const reply = await check("1.10.0", 1);
  expect(reply).toEqual({
    state: "signed-out",
    version: "1.10.0",
    message:
      "Pi is not signed in to example, its default provider. Sign in with Pi, then check again.",
  });
});

test("the sign-in check gets only what the version check left of the shared nine seconds", async () => {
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

test("the first kill at the EOF deadline targets the entire Pi group", async () => {
  let pid = 0;
  let end!: () => void;
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  const clock = new TestClock();
  const session = await piAdapter(() => piStandIn(), clock).open({
    clean: plainText,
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
    const closed = session.close();
    clock.advance(killGraceMs - 1);
    expect(kill.mock.calls.some(([target]) => Math.abs(target) === pid)).toBe(false);
    clock.advance(1);
    await closed;
    expect(kill.mock.calls.find(([target]) => Math.abs(target) === pid)).toEqual([-pid, "SIGKILL"]);
  } finally {
    kill.mockRestore();
    await session.close();
  }
}, 12000);

test("each listed model has its provider and the level Pi starts it with, its own or the usual one within its range", async () => {
  const pi = piAdapter(() => piStandIn(undefined, 0, "levels"));
  const models = await pi.listModels({
    clean: plainText,
    env: { HOME: home },
    signal: new AbortController().signal,
  });
  expect(
    models.map((model) => [model.id, model.provider, model.default, model.defaultThinkingLevel]),
  ).toEqual([
    ["example/vision", "example", true, "high"],
    ["other/reason/v2", "other", false, "low"],
    ["example/plain", "example", false, "off"],
    ["other/lofty", "other", false, "high"],
  ]);
});

test.each([
  ["late", "", true],
  ["late", "1", false],
  ["late-fail", "", false],
])(
  "a listing reads Pi's newest models first, unless it cannot (%s, offline %s)",
  async (script, offline, newest) => {
    const list = (name: string) =>
      piAdapter(() => piStandIn(undefined, 0, name)).listModels({
        clean: plainText,
        env: { HOME: home, PI_OFFLINE: offline },
        signal: new AbortController().signal,
      });
    const all = await list("normal");
    expect(all.length).toBeGreaterThan(1);
    expect(await list(script)).toHaveLength(newest ? all.length : 1);
  },
);

test("an automatic listing can use the installed catalogue without updating it", async () => {
  const pi = piAdapter(() => piStandIn(undefined, 0, "late"));
  const options = { clean: plainText, env: { HOME: home }, signal: new AbortController().signal };
  expect(await pi.listModels({ ...options, refreshCatalogue: false })).toHaveLength(1);
  expect((await pi.listModels({ ...options, refreshCatalogue: true })).length).toBeGreaterThan(1);
});

test("a listing goes on with the models Pi has when the newest take over ten seconds", async () => {
  const clock = new TestClock();
  const listing = piAdapter(() => piStandIn(undefined, 0, "late-hang"), clock).listModels({
    clean: plainText,
    env: { HOME: home },
    signal: new AbortController().signal,
  });
  expect(clock.pending).toBe(1);
  clock.advance(10_000);
  expect(await listing).toHaveLength(1);
});

test("aborting a listing removes the working folder and ends the child", async () => {
  const controller = new AbortController();
  const pi = piAdapter(() => piStandIn("hang-listing"));
  const listing = pi.listModels({
    clean: plainText,
    env: { HOME: home },
    signal: controller.signal,
  });
  try {
    const trace = await vi.waitFor(
      () =>
        JSON.parse(readFileSync(join(home, "pi-listings"), "utf8")) as {
          folder: string;
          pid: number;
        },
      { timeout: 5000, interval: 5 },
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

test("Pi never receives an option in place of a session id, a model or a level", () => {
  const open = { trusted: true, reference: undefined, env: { HOME: home } };
  expect(() => piArguments({ ...open, reference: "-x" })).toThrow(/session/i);
  expect(() => piArguments({ ...open, model: "-option/name" })).toThrow();
  expect(() => piArguments({ ...open, model: "ok/name", thinkingLevel: "-option" })).toThrow();
  expect(() => piArguments({ ...open, thinkingLevel: "x".repeat(33) })).toThrow();
});
