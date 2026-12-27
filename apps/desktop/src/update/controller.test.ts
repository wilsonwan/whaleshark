import { desktopEntry } from "../desktop-entry";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Updates, type UpdateState } from "./controller";
import { linuxImage } from "./installation";
import { forgetKept, keptPath, lastingName, NotStarted, prepareBackup, recover } from "./images";
import { UpdateStore } from "./store";
import type { WindowsInstall } from "./windows-selection";
import { Unsigned, type releaseFeed } from "./feed";
import { Unreadable } from "./requests";
import { payload } from "../../../../scripts/release-manifest";

vi.mock("node:crypto", async (original) => {
  const crypto = await original<typeof import("node:crypto")>();
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) };
});

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    linkSync: vi.fn(fs.linkSync),
    renameSync: vi.fn(fs.renameSync),
    openSync: vi.fn(fs.openSync),
    unlinkSync: vi.fn(fs.unlinkSync),
  };
});

let root: string;
let store: UpdateStore;
let old: string;
let next: string;
/** Whether the test lets the new version take the place of the old one for good. */
let replaced: boolean;
const refresh = vi.fn();
const restart = vi.fn();
const beforeRestart = vi.fn(async () => true);
const eligible = vi.fn(() => true);
const version = "1.2.3";
const bytes = Buffer.from("stand-in");
const offer = { version, digest: createHash("sha256").update(bytes).digest("hex") };
const feed = {
  check: vi.fn<ReturnType<typeof releaseFeed>["check"]>(),
  image: vi.fn<ReturnType<typeof releaseFeed>["image"]>(),
};
const running = "1.2.2";
const instances: Updates[] = [];
const launch = async (path = old, appVersion = running, ready = true) => {
  const updates = new Updates({
    store,
    version: appVersion,
    feed,
    restart,
    beforeRestart,
    eligible,
    image: path ? linuxImage(path, process.getuid!()) : undefined,
  });
  instances.push(updates);
  const states: UpdateState[] = [];
  const page = updates.page(
    () => ready,
    (state) => states.push(state),
  );
  await updates.loaded(refresh);
  return { updates, page, states };
};
const start = async () => {
  const app = await launch();
  await app.updates.check();
  return app;
};
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "updates-"));
  old = join(root, "Whaleshark-1.2.2-x86_64.AppImage");
  next = join(root, lastingName);
  writeFileSync(old, "previous", { mode: 0o700 });
  store = new UpdateStore(join(root, "profile"));
  mkdirSync(store.folder);
  replaced = false;
  vi.resetAllMocks();
  feed.check.mockResolvedValue(offer);
  feed.image.mockImplementation(async (_offer, _signal, receive) =>
    receive(bytes, bytes.length, bytes.length),
  );
});
afterEach(() => {
  for (const app of instances.splice(0)) app.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (!replaced) expect(readFileSync(old, "utf8")).toBe("previous");
  rmSync(root, { recursive: true, force: true });
});

test.each([true, false])(
  "a daily start survives restarts even on failure (success %s)",
  async (success) => {
    const original = Date.UTC(2025, 0, 1);
    vi.useFakeTimers({ now: original });
    const starts: Array<number | undefined> = [];
    const firstStart = original + 30000;
    feed.check.mockImplementation(async () => {
      starts.push(store.read().started);
      if (!success) throw Error();
      return offer;
    });
    const { updates } = await launch();
    await vi.advanceTimersByTimeAsync(29999);
    expect(feed.check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(starts).toEqual([firstStart]);
    expect(updates.snapshot().kind).toBe(success ? "available" : "failed");
    updates.stop();
    const second = await launch();
    await vi.advanceTimersByTimeAsync(86400000 - 1);
    expect(feed.check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30001);
    expect(starts).toEqual([firstStart, firstStart + 86400000 + 30000]);
    expect(feed.check).toHaveBeenCalledTimes(2);
    second.updates.stop();
    vi.setSystemTime(original);
    const third = await launch();
    expect(store.read().started).toBe(original);
    await vi.advanceTimersByTimeAsync(86400000 - 1);
    expect(feed.check).toHaveBeenCalledTimes(2);
    third.updates.automatic(false);
    third.updates.stop();
    const last = await launch();
    expect(last.updates.snapshot().automatic).toBe(false);
    await vi.advanceTimersByTimeAsync(86400000);
    expect(feed.check).toHaveBeenCalledTimes(2);
    feed.check.mockResolvedValue(undefined);
    await last.updates.check();
    expect(feed.check).toHaveBeenCalledTimes(3);
    expect(store.read().started).toBe(original);
    expect(last.updates.snapshot().result).toBe("current");
  },
);

test("declining the update restart keeps the old image and offers the update again", async () => {
  const { updates } = await start();
  beforeRestart.mockResolvedValueOnce(false);
  await updates.download(version, 1);
  expect(restart).not.toHaveBeenCalled();
  expect(readFileSync(old, "utf8")).toBe("previous");
  expect(existsSync(next)).toBe(false);
  expect(store.read().attempt).toBeUndefined();
  expect(updates.snapshot().kind).toBe("available");
  await updates.download(version, updates.snapshot().offerId);
  expect(restart).toHaveBeenCalledOnce();
});

test("turning off cancels the coalesced automatic check even if its reply arrives late", async () => {
  let finish!: () => void;
  feed.check.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(offer);
      }),
  );
  const { updates } = await launch();
  const pending = updates.check(true);
  await updates.check();
  updates.automatic(false);
  expect(feed.check.mock.calls[0][0].aborted).toBe(true);
  finish();
  await pending;
  expect(updates.snapshot().version).toBeUndefined();
  expect(feed.check).toHaveBeenCalledOnce();
  await updates.check();
  await updates.download(version, 1);
  expect(restart).toHaveBeenCalledOnce();
});

test("broken, excessive, linked or read-only preferences are put aside, and checks go on", async () => {
  const other = join(root, "other");
  const valid = '{"automatic":true}';
  writeFileSync(other, valid);
  for (const bad of [
    "{",
    "{}",
    '{"automatic":"true"}',
    '{"automatic":true,"started":-1}',
    '{"automatic":true,"unknown":0}',
    '{"automatic":true,"started":1.5}',
    '{"automatic":true,"started":9007199254740992}',
    '{"automatic":true,"started":"0"}',
    Buffer.concat([
      Buffer.from('{"automatic":true,"installed":"1.2.'),
      Buffer.from([0xff]),
      Buffer.from('"}'),
    ]),
    '{"automatic":true,"attempt":{}}',
    valid.padEnd(16385),
    "link",
    "hard",
    "readonly",
  ]) {
    if (bad === "link") symlinkSync(other, store.path);
    else if (bad === "hard") linkSync(other, store.path);
    else if (bad === "readonly") writeFileSync(store.path, valid, { mode: 0o400 });
    else writeFileSync(store.path, bad);
    if (Buffer.isBuffer(bad)) expect(() => store.read()).toThrow(TypeError);
    const { updates } = await launch();
    await updates.check(true);
    expect(updates.snapshot()).toMatchObject({ kind: "available", automatic: true });
    expect(updates.snapshot().problem).toBeUndefined();
    expect(store.read()).toEqual({ automatic: true, started: expect.any(Number) });
    expect(existsSync(store.path + ".damaged")).toBe(true);
    rmSync(store.path);
  }
  writeFileSync(store.path, valid.padEnd(16384));
  expect(store.read().automatic).toBe(true);
  expect(readFileSync(other, "utf8")).toBe(valid);
  feed.check.mockClear();
});

test("preferences that cannot be written pause automatic checks", async () => {
  const { updates } = await launch();
  vi.spyOn(store, "save").mockImplementation(() => {
    throw Error();
  });
  await updates.check(true);
  expect(updates.snapshot().problem).toBe("storage");
  expect(feed.check).not.toHaveBeenCalled();
});

test("failed checks withdraw the old offer and expose only the fixed failure", async () => {
  const { updates } = await launch();
  for (const [error, reason] of [
    [Error("private"), "offline"],
    [new Unreadable(), "unreadable"],
    [new Unsigned(), "unsigned"],
  ] as const) {
    await updates.check();
    const id = updates.snapshot().offerId;
    feed.check.mockRejectedValueOnce(error);
    const checking = updates.check();
    expect(updates.snapshot()).toMatchObject({
      kind: "checking",
      version: undefined,
      offerId: undefined,
      result: undefined,
    });
    await Promise.all([checking, updates.download(version, id)]);
    expect(updates.snapshot()).toMatchObject({
      kind: "failed",
      result: "failed",
      reason,
      version: undefined,
      offerId: undefined,
    });
    await updates.download(version, id);
  }
  expect(feed.image).not.toHaveBeenCalled();
});

test("a download takes the newest release, though the offer was for one before it", async () => {
  const { updates } = await start();
  await updates.check();
  const newest = { ...offer, version: "1.2.4" };
  const states: UpdateState[] = [];
  updates.page(
    () => true,
    (state) => states.push(state),
  );
  feed.check.mockResolvedValueOnce(newest);
  await updates.download(version, updates.snapshot().offerId);
  expect(feed.image.mock.calls[0]?.[0]).toEqual(newest);
  expect(updates.snapshot()).toMatchObject({ kind: "ready", version: "1.2.4" });
  expect(states[0]).toMatchObject({ kind: "downloading", received: 0, version });
  for (const state of states)
    expect(state).toMatchObject({ result: "available", version: expect.any(String) });
});

test("a download can be cancelled while it asks for the newest release, and the offer stays", async () => {
  const { updates } = await start();
  feed.check.mockImplementationOnce(
    (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  const download = updates.download(version, updates.snapshot().offerId);
  await vi.waitFor(() => expect(feed.check).toHaveBeenCalledTimes(2));
  updates.cancel();
  await download;
  expect(updates.snapshot()).toMatchObject({ kind: "available", result: "available", version });
  expect(updates.snapshot().received).toBeUndefined();
  expect(feed.image).not.toHaveBeenCalled();
});

test("a download goes on with the offer when no newer release can be learned", async () => {
  const { updates } = await start();
  await updates.check();
  feed.check.mockRejectedValueOnce(Error("offline"));
  await updates.download(version, updates.snapshot().offerId);
  expect(feed.image.mock.calls[0]?.[0]).toEqual(offer);
  expect(updates.snapshot()).toMatchObject({ kind: "ready", version });
});

test("A copy without an install target refuses the download; repeated Linux checks invalidate stale actions", async () => {
  const windows = await launch("");
  await windows.updates.check();
  expect(windows.updates.snapshot().canDownload).toBe(false);
  await windows.updates.download(version, 1);
  const { updates } = await start();
  await updates.check();
  for (const args of [
    [version, 1],
    [version, "3"],
    ["1.2.4", 3],
    [{}, 3],
    [version, 2.1],
    [version, Infinity],
  ])
    await updates.download(...(args as [unknown, unknown]));
  expect(feed.image).not.toHaveBeenCalled();
  await Promise.all([updates.download(version, 3), updates.download(version, 3), updates.check()]);
  expect(feed.image).toHaveBeenCalledOnce();
  expect(feed.check).toHaveBeenCalledTimes(4);
  expect(restart).toHaveBeenCalledExactlyOnceWith(next);
  expect(readFileSync(next)).toEqual(bytes);
  expect(lstatSync(next).mode & 0o777).toBe(0o700);
  expect(store.read().attempt?.pending).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
  expect(existsSync(old)).toBe(true);
  replaced = true;
  await launch(next, version);
  expect(refresh).toHaveBeenCalledOnce();
  expect(store.read()).toEqual({ automatic: true, installed: version });
  expect(readdirSync(root).sort()).toEqual([lastingName, "profile"]);
});

test("a nightly build installs a newer nightly image and is current when offered anything else", async () => {
  const running = "0.0.1-nightly.20261221.1";
  const later = "0.0.1-nightly.20261222.1";
  replaced = true;
  const { updates } = await launch(old, running);
  for (const version of ["0.0.2", "0.0.1-nightly.20261220.1", running]) {
    feed.check.mockResolvedValueOnce({ ...offer, version });
    await updates.check();
    expect(updates.snapshot()).toMatchObject({ kind: "idle", result: "current" });
    await updates.download(version, updates.snapshot().offerId);
  }
  expect(feed.image).not.toHaveBeenCalled();
  feed.check.mockResolvedValueOnce({ ...offer, version: later });
  await updates.check();
  expect(updates.snapshot()).toMatchObject({ kind: "available", version: later });
  await updates.download(later, updates.snapshot().offerId);
  expect(restart).toHaveBeenCalledExactlyOnceWith(next);
  expect(readFileSync(next)).toEqual(bytes);
  await launch(next, later);
  expect(refresh).toHaveBeenCalledOnce();
  expect(store.read()).toEqual({ automatic: true, installed: later });
});

test("waits for every page both before staging and at handoff, then denies new activity", async () => {
  const { updates, page, states } = await start();
  const other = updates.page(
    () => true,
    () => {},
  );
  page.busy("upload", true);
  other.busy("dictation", true);
  const pending = updates.download(version, 1);
  expect(updates.snapshot().kind).toBe("waiting");
  other.busy("dictation", false);
  await Promise.resolve();
  expect(feed.image).not.toHaveBeenCalled();
  let resume!: () => void;
  const waiting = new Promise<void>((done) => {
    resume = done;
  });
  updates.page(
    () => true,
    (state) => {
      if (state.kind === "waiting") resume();
    },
  );
  feed.image.mockImplementationOnce(async (_offer, _signal, receive) => {
    const attempt = store.read().attempt!;
    expect(attempt.pending).toBe(false);
    expect(lstatSync(join(root, attempt.name)).mode & 0o777).toBe(0o600);
    other.busy("dictation", true);
    await receive(bytes, bytes.length);
  });
  page.busy("upload", false);
  await waiting;
  expect(states.some((state) => state.received === bytes.length && state.total === undefined)).toBe(
    true,
  );
  expect(restart).not.toHaveBeenCalled();
  other.busy("dictation", false);
  await pending;
  expect(updates.snapshot().kind).toBe("ready");
  expect(page.busy("upload", true)).toBe(false);
  expect(restart).toHaveBeenCalledOnce();
});

test.each([
  "cancel",
  "late",
  "lost",
  "changed",
  "checksum",
  "disk",
  "restart",
  "record",
  "unknown",
  "readonly",
  "eligibility",
])("leaves the running app usable after %s", async (failure) => {
  const { updates, page } = await start();
  let live = failure !== "unknown";
  const other = updates.page(
    () => live,
    (state) => {
      if (failure === "cancel" && state.kind === "verifying") updates.cancel();
    },
  );
  if (failure === "eligibility") eligible.mockReturnValueOnce(false);
  if (failure === "restart")
    restart.mockImplementationOnce(() => {
      throw Error();
    });
  feed.image.mockImplementationOnce(async (_offer, _signal, receive) => {
    if (failure === "late") updates.cancel();
    if (failure === "lost") other.detach();
    if (failure === "disk") throw Error("disk");
    if (failure === "readonly") chmodSync(root, 0o500);
    const data = failure === "checksum" ? Buffer.from("substituted") : bytes;
    await receive(data, data.length);
    if (failure === "changed") writeFileSync(join(root, store.read().attempt!.name), "changed");
    if (failure === "record") rmSync(store.path);
  });
  await updates.download(version, 1);
  chmodSync(root, 0o700);
  live = true;
  if (failure === "restart") expect(restart).toHaveBeenCalledOnce();
  else expect(restart).not.toHaveBeenCalled();
  expect(existsSync(next)).toBe(false);
  if (failure === "checksum" || failure === "changed")
    expect(updates.snapshot().reason).toBe("checksum");
  expect(page.busy("dictation", true)).toBe(true);
  if (failure === "readonly") {
    expect(store.read().attempt).toBeDefined();
    expect((await launch()).updates.snapshot().problem).toBe("interrupted");
  }
  expect(readdirSync(root).filter((name) => name.endsWith(".part"))).toEqual([]);
  expect(store.read().attempt).toBeUndefined();
});

test.each([
  "wrong",
  "failed",
  "corrupt",
  "replaced",
  "link",
  "partial",
  "before",
  "both",
  "placed",
])("recovers safely from interruption at %s", async (stage) => {
  const { updates } = await start();
  await updates.download(version, 1);
  const attempt = store.read().attempt!;
  const temp = join(root, attempt.name);
  writeFileSync(join(root, "unrelated"), "keep");
  if (stage === "wrong" || stage === "failed") {
    const retry = await launch(next, stage === "wrong" ? "1.2.4" : version, stage !== "failed");
    expect(retry.updates.snapshot().problem).toBe("interrupted");
    expect(refresh).not.toHaveBeenCalled();
    expect(existsSync(next)).toBe(true);
  }
  if (stage === "corrupt") writeFileSync(next, "damaged");
  if (stage === "replaced" || stage === "link") {
    rmSync(next);
    if (stage === "link") symlinkSync(old, next);
    else writeFileSync(next, bytes);
  }
  if (stage === "before" || stage === "partial") renameSync(next, temp);
  if (stage === "both") linkSync(next, temp);
  if (stage === "partial") {
    store.save({ attempt: { ...attempt, pending: false } });
    writeFileSync(temp, "unfinished");
  }
  const recovery = await launch();
  expect(recovery.updates.snapshot().problem).toBe("interrupted");
  expect(refresh).not.toHaveBeenCalled();
  expect(existsSync(temp)).toBe(false);
  expect(existsSync(next)).toBe(["replaced", "link", "corrupt"].includes(stage));
  expect(readFileSync(join(root, "unrelated"), "utf8")).toBe("keep");
  expect(store.read().attempt).toBeUndefined();
  expect(
    await recover(linuxImage(old, process.getuid!()), store, running, () => true, refresh),
  ).toBe("normal");
  expect(restart).toHaveBeenCalledOnce();
});

test("only the two activity kinds and boolean transitions are accepted, including cancellation while waiting", async () => {
  const { updates, page } = await start();
  for (const args of [[], ["upload"], ["dictation", 1], ["upload", true, false], ["unknown", true]])
    expect(page.busy(...args)).toBe(false);
  expect(page.busy("dictation", true)).toBe(true);
  const pending = updates.download(version, 1);
  updates.cancel();
  await pending;
  expect(feed.image).not.toHaveBeenCalled();
  expect(updates.snapshot().kind).toBe("available");
  page.detach();
  expect(page.busy("dictation", false)).toBe(false);
});

function managedLauncher() {
  const share = join(root, "share");
  const entry = join(share, "applications/whaleshark.desktop");
  const icon = join(root, "icon");
  mkdirSync(join(share, "applications"), { recursive: true });
  writeFileSync(icon, "stand-in icon");
  const previous = "[Desktop Entry]\nExec=" + old + "\nX-Whaleshark-Entry=1\n";
  writeFileSync(entry, previous);
  refresh.mockImplementation(() =>
    desktopEntry("refresh", root, { APPIMAGE: next, XDG_DATA_HOME: share }, icon),
  );
  return { entry, previous, icon };
}

test.each(["settings", "autostart", "menu"])(
  "the menu still launches after a failed %s write or read",
  async (failure) => {
    const { entry, icon } = managedLauncher();
    const { updates } = await start();
    await updates.download(version, 1);
    if (failure === "settings")
      vi.spyOn(store, "save").mockImplementation(() => {
        throw Object.assign(Error(), { code: "ENOSPC" });
      });
    if (failure === "autostart") {
      mkdirSync(join(root, ".config/autostart"), { recursive: true });
      writeFileSync(join(root, ".config/autostart/whaleshark.desktop"), Buffer.from([255]));
    }
    if (failure === "menu") unlinkSync(icon);
    replaced = failure !== "menu";
    await launch(next, version);
    expect(readFileSync(entry, "utf8")).toContain(
      replaced ? 'Exec="' + next + '" %U' : "Exec=" + old,
    );
    expect(existsSync(old)).toBe(!replaced);
  },
);

test("only the verified image with a loaded page refreshes the managed launcher in a temporary home", async () => {
  const { entry, previous } = managedLauncher();
  const { updates } = await start();
  await updates.download(version, 1);
  expect(readFileSync(entry, "utf8")).toBe(previous);
  await launch(next, version, false);
  expect(readFileSync(entry, "utf8")).toBe(previous);
  await launch(next, "1.2.5");
  expect(readFileSync(entry, "utf8")).toBe(previous);
  replaced = true;
  await launch(next, version);
  expect(readFileSync(entry, "utf8")).toContain('Exec="' + next + '" %U');
  expect(existsSync(old)).toBe(false);
});

test("busy activity starting during the final read requires a fresh digest after it ends", async () => {
  const { updates, page } = await start();
  let resume!: () => void;
  const waiting = new Promise<void>((resolve) => {
    resume = resolve;
  });
  eligible.mockImplementationOnce(() => page.busy("upload", true));
  updates.page(
    () => true,
    (state) => {
      if (state.kind === "waiting") resume();
    },
  );
  const pending = updates.download(version, 1);
  await waiting;
  writeFileSync(join(root, store.read().attempt!.name), "substituted");
  page.busy("upload", false);
  await pending;
  expect(updates.snapshot().reason).toBe("checksum");
  expect(restart).not.toHaveBeenCalled();
  expect(existsSync(next)).toBe(false);
});

test.each([true, false])(
  "manual checks wait for the Windows drive probe and run once (automatic %s)",
  async (automatic) => {
    let finish!: (local: boolean) => void;
    const probe = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const install: Pick<WindowsInstall, "recover"> = { recover: () => "normal" };
    const windows = { install: install as WindowsInstall, local: () => probe, extract: vi.fn() };
    const updates = new Updates({ store, version: running, feed, restart, eligible, windows });
    instances.push(updates);
    updates.automatic(automatic);
    const loaded = updates.loaded(refresh);
    await updates.check();
    await updates.check();
    expect(feed.check).not.toHaveBeenCalled();
    finish(true);
    await loaded;
    expect(feed.check).toHaveBeenCalledOnce();
    expect(updates.snapshot()).toMatchObject({ canDownload: true, result: "available" });
    expect(store.read().started).toBeUndefined();
  },
);

test("a slow window gets the first automatic check as soon as it loads", async () => {
  vi.useFakeTimers();
  const updates = new Updates({ store, version: running, feed, restart, eligible });
  instances.push(updates);
  await vi.advanceTimersByTimeAsync(31000);
  expect(feed.check).not.toHaveBeenCalled();
  await updates.loaded(refresh);
  expect(feed.check).toHaveBeenCalledOnce();
  store.save({ started: undefined });
  await vi.advanceTimersByTimeAsync(3599999);
  expect(feed.check).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1);
  expect(feed.check).toHaveBeenCalledTimes(2);
});

test.each(["another copy", "a replacement", "a wrong-version start"])(
  "%s can retry without deleting the interrupted image",
  async (scenario) => {
    const { updates } = await start();
    await updates.download(version, 1);
    updates.stop();
    const attempt = store.read().attempt!;
    let path = old;
    let current = running;
    let preserved = next;
    let retry = version;
    if (scenario === "a wrong-version start") {
      path = next;
      current = "1.2.4";
      retry = "1.2.5";
    } else {
      preserved = join(root, attempt.name);
      renameSync(next, preserved);
      if (scenario === "another copy") path = join(root, "another");
      else renameSync(old, join(root, "backup"));
      writeFileSync(path, "previous", { mode: 0o700 });
    }
    const { original } = linuxImage(path, process.getuid!());
    const app = await launch(path, current);
    expect(app.updates.snapshot().problem).toBe("interrupted");
    expect(refresh).not.toHaveBeenCalled();
    feed.check.mockResolvedValue({ ...offer, version: retry });
    await app.updates.check();
    await app.updates.download(retry, app.updates.snapshot().offerId);
    expect(feed.image).toHaveBeenCalledTimes(2);
    expect(restart).toHaveBeenCalledTimes(2);
    expect(restart).toHaveBeenLastCalledWith(scenario === "a replacement" ? next : path);
    expect(store.read().attempt).toMatchObject({
      version: retry,
      pending: true,
      original,
    });
    expect(readFileSync(preserved)).toEqual(bytes);
  },
);

test("an upload starting during staging delays the request and download progress", async () => {
  const { updates, page, states } = await start();
  const save = store.save.bind(store);
  vi.spyOn(store, "save").mockImplementation((change) => {
    save(change);
    if (change.attempt && !change.attempt.pending) page.busy("upload", true);
  });
  const waiting = new Promise<void>((resolve) => {
    updates.page(
      () => true,
      (state) => {
        if (state.kind === "waiting") resolve();
      },
    );
  });
  const pending = updates.download(version, 1);
  await waiting;
  expect(feed.image).not.toHaveBeenCalled();
  expect(states.some((state) => state.received)).toBe(false);
  page.busy("upload", false);
  await pending;
  expect(feed.image).toHaveBeenCalledOnce();
  expect(restart).toHaveBeenCalledOnce();
});

test("the daily gate reopens exactly 24 hours after a clock correction", async () => {
  const original = Date.UTC(2025, 0, 1);
  vi.useFakeTimers({ now: original });
  const { updates } = await launch();
  await updates.check(true);
  const corrected = original - 3600000;
  vi.setSystemTime(corrected);
  await updates.check(true);
  expect(store.read().started).toBe(corrected);
  vi.setSystemTime(corrected + 86400000 - 1);
  await updates.check(true);
  expect(feed.check).toHaveBeenCalledOnce();
  vi.setSystemTime(corrected + 86400000);
  await updates.check(true);
  expect(feed.check).toHaveBeenCalledTimes(2);
});

test("only one action can wait and a retry requires its new offer id", async () => {
  const { updates, page, states } = await start();
  page.busy("upload", true);
  const first = updates.download(version, 1);
  const duplicate = updates.download(version, 1);
  expect(states.filter((state) => state.kind === "waiting")).toHaveLength(1);
  page.busy("upload", false);
  feed.image.mockRejectedValueOnce(Error());
  await Promise.all([first, duplicate]);
  expect(updates.snapshot()).toMatchObject({ kind: "failed", offerId: 2 });
  await updates.download(version, 1);
  expect(feed.image).toHaveBeenCalledOnce();
  await updates.download(version, 2);
  expect(feed.image).toHaveBeenCalledTimes(2);
  expect(restart).toHaveBeenCalledExactlyOnceWith(next);
});

test("Later follows the verified version across pages until a newer offer or a new start", async () => {
  const { updates, page } = await start();
  updates.later(version, "1");
  updates.later("1.2.4", 1);
  expect(updates.snapshot().dismissed).toBeUndefined();
  updates.later(version, 1);
  page.detach();
  updates.page(
    () => true,
    () => {},
  );
  expect(updates.snapshot().dismissed).toBe(true);
  await updates.check();
  expect(updates.snapshot()).toMatchObject({ version, offerId: 2, dismissed: true });
  feed.check.mockResolvedValueOnce({ ...offer, version: "1.2.4" });
  await updates.check();
  updates.later(version, 1);
  expect(updates.snapshot().dismissed).toBeUndefined();
  updates.later("1.2.4", 3);
  updates.stop();
  expect((await start()).updates.snapshot().dismissed).toBeUndefined();
});

test.each(["readiness", "eligibility", "original"])(
  "handoff rechecks %s after streaming",
  async (guard) => {
    const { updates } = await start();
    let verifying = 0;
    let ready = true;
    updates.page(
      () => ready,
      (state) => {
        if (state.kind !== "verifying" || ++verifying !== 2) return;
        if (guard === "readiness") ready = false;
        if (guard === "eligibility") eligible.mockReturnValue(false);
        if (guard === "original") {
          renameSync(old, join(root, "backup"));
          writeFileSync(old, "previous", { mode: 0o700 });
        }
      },
    );
    await updates.download(version, 1);
    expect(feed.image).toHaveBeenCalledOnce();
    expect(updates.snapshot().kind).toBe("failed");
    expect(restart).not.toHaveBeenCalled();
    expect(existsSync(next)).toBe(false);
    expect(store.read().attempt).toBeUndefined();
  },
);

test("staging refuses an existing temporary name without opening the payload", async () => {
  const { updates } = await start();
  const uuid = randomUUID();
  vi.mocked(randomUUID).mockReturnValue(uuid);
  const temp = join(root, ".whaleshark-" + uuid + ".part");
  writeFileSync(temp, "unrelated");
  await updates.download(version, 1);
  expect(updates.snapshot().kind).toBe("failed");
  expect(feed.image).not.toHaveBeenCalled();
  expect(readFileSync(temp, "utf8")).toBe("unrelated");
  expect(store.read().attempt).toBeUndefined();
});

test.each(["changed bytes", "a replacement", "an extra link", "a changed record"])(
  "placement refuses %s after the last digest",
  async (change) => {
    const { updates } = await start();
    const save = store.save.bind(store);
    let temp!: string;
    const other = join(root, "other");
    vi.spyOn(store, "save").mockImplementation((value) => {
      save(value);
      if (!value.attempt?.pending) return;
      temp = join(root, value.attempt.name);
      if (change === "changed bytes") writeFileSync(temp, "changed");
      if (change === "a replacement") {
        renameSync(temp, other);
        writeFileSync(temp, bytes, { mode: 0o600 });
      }
      if (change === "an extra link") linkSync(temp, other);
      if (change === "a changed record") save({ attempt: undefined });
    });
    await updates.download(version, 1);
    expect(temp).toBeDefined();
    expect(linkSync).not.toHaveBeenCalledWith(temp, next);
    expect(restart).not.toHaveBeenCalled();
    expect(existsSync(next)).toBe(false);
    expect(updates.snapshot().kind).toBe("failed");
    if (change === "a replacement") expect(readFileSync(temp)).toEqual(bytes);
    else expect(existsSync(temp)).toBe(false);
    if (existsSync(other)) expect(lstatSync(other).mode & 0o777).toBe(0o600);
  },
);

test.each(["file", "directory"])(
  "a different %s identity cannot confirm the pending release",
  async (changed) => {
    const { updates } = await start();
    await updates.download(version, 1);
    updates.stop();
    const attempt = store.read().attempt!;
    const folder = join(root, "moved");
    mkdirSync(folder);
    if (changed === "file") {
      renameSync(next, join(folder, "original"));
      writeFileSync(next, bytes, { mode: 0o700 });
    } else {
      const moved = join(folder, "Whaleshark-1.2.3-x86_64.AppImage");
      renameSync(next, moved);
      next = moved;
    }
    const retry = await launch(next, version);
    expect(retry.updates.snapshot().problem).toBe("interrupted");
    expect(store.read().attempt).toEqual(attempt);
    expect(refresh).not.toHaveBeenCalled();
    expect(readFileSync(next)).toEqual(bytes);
  },
);

test("recovery preserves renamed, replaced and unrelated files beside a partial download", async () => {
  const { updates } = await start();
  await updates.download(version, 1);
  updates.stop();
  const attempt = store.read().attempt!;
  const temp = join(root, attempt.name);
  const other = join(root, ".whaleshark-" + randomUUID() + ".part");
  renameSync(next, other);
  writeFileSync(temp, bytes);
  writeFileSync(next, bytes);
  store.save({ attempt: { ...attempt, pending: false } });
  await launch();
  expect(store.read().attempt).toBeUndefined();
  for (const name of [other, temp, next]) expect(readFileSync(name)).toEqual(bytes);
});

test("moving the original and its partial to a different folder gives no cleanup rights", async () => {
  const { updates } = await start();
  await updates.download(version, 1);
  updates.stop();
  const attempt = store.read().attempt!;
  const folder = join(root, "other");
  mkdirSync(folder);
  const moved = join(folder, "original");
  const temp = join(folder, attempt.name);
  renameSync(old, moved);
  renameSync(next, temp);
  try {
    await launch(moved);
    expect(store.read().attempt).toEqual(attempt);
    expect(readFileSync(temp)).toEqual(bytes);
  } finally {
    renameSync(moved, old);
  }
});

test("a failed cleanup leaves the partial alone and still allows a fresh download", async () => {
  const { updates } = await start();
  await updates.download(version, 1);
  updates.stop();
  const attempt = store.read().attempt!;
  const temp = join(root, attempt.name);
  renameSync(next, temp);
  store.save({ attempt: { ...attempt, pending: false } });
  const unlink = vi.mocked(unlinkSync).getMockImplementation()!;
  vi.mocked(unlinkSync).mockImplementation((path) => {
    if (path === temp) throw Object.assign(Error(), { code: "EACCES" });
    unlink(path);
  });
  const retry = await start();
  expect(retry.updates.snapshot().problem).toBe("interrupted");
  expect(store.read().attempt?.file).toBe(attempt.file);
  await retry.updates.download(version, retry.updates.snapshot().offerId);
  expect(restart).toHaveBeenCalledTimes(2);
  expect(readFileSync(temp)).toEqual(bytes);
  expect(readFileSync(next)).toEqual(bytes);
  expect(store.read().attempt?.pending).toBe(true);
  expect(store.read().attempt?.file).not.toBe(attempt.file);
});

test("a file swapped as it opens for execution permission stays non-executable", async () => {
  const { updates } = await start();
  const open = vi.mocked(openSync).getMockImplementation()!;
  let swapped: string | undefined;
  vi.mocked(openSync).mockImplementation((path, flags, mode) => {
    if (typeof path === "string" && path.endsWith(".part")) {
      swapped = path;
      renameSync(path, join(root, "verified"));
      writeFileSync(path, bytes, { mode: 0o600 });
    }
    return open(path, flags, mode);
  });
  await updates.download(version, 1);
  expect(swapped).toBeDefined();
  expect(lstatSync(swapped!).mode & 0o777).toBe(0o600);
  expect(restart).not.toHaveBeenCalled();
  expect(existsSync(next)).toBe(false);
});

const foundFile = () => join(store.folder, "update-found.json");

test("what a check found is offered again at the next start, until that version runs", async () => {
  const first = await start();
  const { checked } = first.updates.snapshot();
  first.updates.stop();
  feed.check.mockClear();
  const next = await launch();
  expect(next.updates.snapshot()).toMatchObject({ kind: "available", version, checked });
  next.updates.later(version, next.updates.snapshot().offerId);
  expect(next.updates.snapshot().dismissed).toBe(true);
  next.updates.stop();
  const updated = await launch(old, version);
  expect(updated.updates.snapshot().kind).toBe("idle");
  expect(existsSync(foundFile())).toBe(false);
  expect(feed.check).not.toHaveBeenCalled();
});

test("the time of a check is the same after a restart, however long the check takes to end", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => ++now);
  const first = await start();
  const { checked } = first.updates.snapshot();
  first.updates.stop();
  const next = await launch();
  expect(next.updates.snapshot().checked).toBe(checked);
});

test("a check that finds nothing forgets the offer, and one that fails keeps it", async () => {
  const { updates } = await start();
  feed.check.mockRejectedValueOnce(Error("offline"));
  await updates.check();
  expect(existsSync(foundFile())).toBe(true);
  feed.check.mockResolvedValueOnce(undefined);
  await updates.check();
  expect(existsSync(foundFile())).toBe(false);
});

test("an offer from an earlier start is downloaded only after the release is read again", async () => {
  (await start()).updates.stop();
  const { updates } = await launch();
  feed.check.mockRejectedValueOnce(Error("offline"));
  await updates.download(version, updates.snapshot().offerId);
  expect(feed.image).not.toHaveBeenCalled();
  expect(updates.snapshot()).toMatchObject({
    kind: "failed",
    reason: "download",
    result: "available",
    version,
  });
  updates.stop();
  const again = await launch();
  await again.updates.download(version, again.updates.snapshot().offerId);
  expect(feed.image.mock.calls[0]?.[0]).toEqual(offer);
  expect(again.updates.snapshot()).toMatchObject({ kind: "ready", version });
});

test.each(["{", '{"version":"9.9","checked":1}', '{"version":"1.2.3"}'])(
  "a kept offer that cannot be read is no offer and no problem: %s",
  async (text) => {
    writeFileSync(foundFile(), text);
    const { updates } = await launch();
    expect(updates.snapshot().kind).toBe("idle");
    expect(updates.snapshot().problem).toBeUndefined();
  },
);

const pin = () => {
  replaced = true;
  const path = join(root, "my-pin.AppImage");
  renameSync(old, path);
  return path;
};

const images = () => readdirSync(root).filter((name) => name !== "profile");

test("a name without a version keeps its path, and the version before goes once the new one is there", async () => {
  const path = pin();
  const { updates } = await launch(path);
  await updates.check();
  restart.mockImplementationOnce(() => {
    expect(readFileSync(path)).toEqual(bytes);
    expect(readFileSync(keptPath(path), "utf8")).toBe("previous");
  });
  await updates.download(version, 1);
  expect(restart).toHaveBeenCalledExactlyOnceWith(path);
  expect(updates.snapshot().kind).toBe("ready");
  writeFileSync(keptPath(path) + ".tried", "1");
  const after = await launch(path, version);
  expect(after.updates.snapshot().problem).toBeUndefined();
  expect(refresh).toHaveBeenCalledOnce();
  expect(images()).toEqual(["my-pin.AppImage"]);
  forgetKept(path, process.getuid!());
  expect(() => linuxImage(path, process.getuid!())).not.toThrow();
});

test("a versioned name keeps its path when the lasting name is taken", async () => {
  replaced = true;
  writeFileSync(next, "mine");
  const { updates } = await start();
  await updates.download(version, 1);
  expect(restart).toHaveBeenCalledExactlyOnceWith(old);
  expect(readFileSync(old)).toEqual(bytes);
  await launch(old, version);
  expect(readFileSync(next, "utf8")).toBe("mine");
});

test.each(["my-pin.AppImage", "a versioned name"])(
  "a new version that does not start leaves the old one at %s, usable",
  async (name) => {
    const path = name === "my-pin.AppImage" ? pin() : old;
    const before = images();
    const { updates, page } = await launch(path);
    await updates.check();
    restart.mockRejectedValueOnce(new NotStarted());
    await updates.download(version, 1);
    expect(updates.snapshot()).toMatchObject({ kind: "failed", reason: "start", version });
    expect(images()).toEqual(before);
    expect(readFileSync(path, "utf8")).toBe("previous");
    expect(store.read().attempt).toBeUndefined();
    expect(page.busy("upload", true)).toBe(true);
    page.busy("upload", false);
    await updates.download(version, updates.snapshot().offerId);
    expect(updates.snapshot().kind).toBe("ready");
  },
);

test("a failed rollback rename leaves the backup identified for the next launch", async () => {
  const path = pin();
  const { updates } = await launch(path);
  await updates.check();
  restart.mockImplementationOnce(() => {
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Error("rename failed");
    });
    throw new NotStarted();
  });
  await updates.download(version, 1);
  expect(readFileSync(path)).toEqual(bytes);
  expect(readFileSync(keptPath(path), "utf8")).toBe("previous");
  expect(lstatSync(keptPath(path) + ".identity").ino).toBe(lstatSync(keptPath(path)).ino);
});

test("ordinary startup leaves a personal backup alone", () => {
  const path = pin();
  writeFileSync(keptPath(path), "mine", { mode: 0o600 });
  forgetKept(path, process.getuid!());
  expect(readFileSync(keptPath(path), "utf8")).toBe("mine");
});

test("an interruption between backup unlinks keeps the pending attempt for the next start", async () => {
  const path = pin();
  const { updates } = await launch(path);
  await updates.check();
  await updates.download(version, 1);
  const kept = keptPath(path);
  const unlink = vi.mocked(unlinkSync).getMockImplementation()!;
  vi.mocked(unlinkSync).mockImplementation((file) => {
    if (file === kept) throw Error("interrupted");
    unlink(file);
  });
  const after = await launch(path, version);
  expect(after.updates.snapshot().problem).toBe("interrupted");
  expect(existsSync(kept + ".identity")).toBe(false);
  expect(readFileSync(kept, "utf8")).toBe("previous");
  expect(store.read().attempt?.pending).toBe(true);
  vi.mocked(unlinkSync).mockImplementation(unlink);
  prepareBackup(path, store, version);
  await launch(path, version);
  expect(images()).toEqual(["my-pin.AppImage"]);
  expect(store.read().installed).toBe(version);
});

test("a pending update from an older app identifies its backup by the saved original", async () => {
  const path = pin();
  const { updates } = await launch(path);
  await updates.check();
  await updates.download(version, 1);
  unlinkSync(keptPath(path) + ".identity");
  await launch(path, version);
  forgetKept(path, process.getuid!());
  expect(images()).toEqual(["my-pin.AppImage"]);
});

test.each([true, false])(
  "a personal backup survives cleanup with identity marker: %s",
  async (marked) => {
    const path = pin();
    const { updates } = await launch(path);
    await updates.check();
    await updates.download(version, 1);
    expect(readFileSync(keptPath(path), "utf8")).toBe("previous");
    const mine = join(root, "mine");
    writeFileSync(mine, "mine", { mode: 0o600 });
    renameSync(mine, keptPath(path));
    if (!marked) unlinkSync(keptPath(path) + ".identity");
    await launch(path, version);
    forgetKept(path, process.getuid!());
    expect(readFileSync(keptPath(path), "utf8")).toBe("mine");
  },
);

test("an update refuses to replace a personal backup", async () => {
  const path = pin();
  writeFileSync(keptPath(path), "mine", { mode: 0o600 });
  const { updates } = await launch(path);
  await updates.check();
  await updates.download(version, 1);
  expect(readFileSync(keptPath(path), "utf8")).toBe("mine");
  expect(readFileSync(path, "utf8")).toBe("previous");
  expect(restart).not.toHaveBeenCalled();
});

test("something else under the name for the version before stops the update", async () => {
  const path = pin();
  mkdirSync(keptPath(path));
  const { updates } = await launch(path);
  await updates.check();
  await updates.download(version, 1);
  expect(updates.snapshot()).toMatchObject({ kind: "failed", reason: "download" });
  expect(readFileSync(path, "utf8")).toBe("previous");
  expect(restart).not.toHaveBeenCalled();
});

test("the first start after an update of an earlier version removes only the file it came from", async () => {
  replaced = true;
  const older = join(root, "Whaleshark-1.2.1-x86_64.AppImage");
  writeFileSync(older, "older", { mode: 0o700 });
  const { updates } = await start();
  await updates.download(version, 1);
  const beside = join(root, payload(version)[0].name);
  renameSync(next, beside);
  const after = await launch(beside, version);
  expect(after.updates.snapshot().problem).toBeUndefined();
  expect(images().sort()).toEqual([
    "Whaleshark-1.2.1-x86_64.AppImage",
    "Whaleshark-1.2.3-x86_64.AppImage",
  ]);
});

test("a managed login entry that cannot be rewritten keeps its previous image", async () => {
  const { previous } = managedLauncher();
  const login = join(root, ".config/autostart/whaleshark.desktop");
  mkdirSync(join(root, ".config/autostart"), { recursive: true });
  writeFileSync(login, previous);
  const { updates } = await start();
  await updates.download(version, 1);
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(renameSync).mockImplementation((from, to) => {
    if (to === login) throw Error("read only");
    fs.renameSync(from, to);
  });
  await launch(next, version);
  expect(readFileSync(login, "utf8")).toBe(previous);
  expect(existsSync(old)).toBe(true);
});

test("an inaccessible login directory keeps the image that its entry starts", async () => {
  const { previous } = managedLauncher();
  const folder = join(root, ".config/autostart");
  const login = join(folder, "whaleshark.desktop");
  mkdirSync(folder, { recursive: true });
  writeFileSync(login, previous);
  const { updates } = await start();
  await updates.download(version, 1);
  chmodSync(folder, 0o400);
  try {
    await launch(next, version);
  } finally {
    chmodSync(folder, 0o700);
  }
  expect(readFileSync(login, "utf8")).toBe(previous);
  expect(existsSync(old)).toBe(true);
});
