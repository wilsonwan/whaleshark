import { desktopEntry } from "../desktop-entry";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Updates, type UpdateState } from "./controller";
import { linuxImage } from "./installation";
import { recover } from "./images";
import { UpdateStore } from "./store";
import { Unsigned, type releaseFeed } from "./feed";
import { Unreadable } from "./requests";

let root: string;
let store: UpdateStore;
let old: string;
let next: string;
const refresh = vi.fn();
const restart = vi.fn();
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
  old = join(root, "original");
  next = join(root, "Whaleshark-1.2.3-x86_64.AppImage");
  writeFileSync(old, "previous", { mode: 0o700 });
  store = new UpdateStore(join(root, "profile"));
  mkdirSync(store.folder);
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
  expect(readFileSync(old, "utf8")).toBe("previous");
  rmSync(root, { recursive: true, force: true });
});

test.each([true, false])(
  "a daily start survives restarts even on failure (success %s)",
  async (success) => {
    vi.useFakeTimers();
    const original = Date.now();
    feed.check.mockImplementation(async () => {
      expect(store.read().started).toBe(Date.now());
      if (!success) throw Error();
      return offer;
    });
    const { updates } = await launch();
    await vi.advanceTimersByTimeAsync(29999);
    expect(feed.check).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(updates.snapshot().kind).toBe(success ? "available" : "failed");
    updates.stop();
    const second = await launch();
    await vi.advanceTimersByTimeAsync(86400000 - 1);
    expect(feed.check).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30001);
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

test("broken, excessive, linked or unwritable preferences prevent automatic checks", async () => {
  const other = join(root, "other");
  const valid = '{"automatic":true}';
  writeFileSync(other, valid);
  for (const bad of [
    "{",
    "{}",
    '{"automatic":"true"}',
    '{"automatic":true,"started":-1}',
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
    const { updates } = await launch();
    await updates.check(true);
    expect(updates.snapshot().problem).toBe("storage");
    expect(feed.check).not.toHaveBeenCalled();
    rmSync(store.path);
  }
  writeFileSync(store.path, valid.padEnd(16384));
  expect(store.read().automatic).toBe(true);
  expect(readFileSync(other, "utf8")).toBe(valid);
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
    await updates.check();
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

test("Windows refuses the download; repeated Linux checks invalidate stale actions", async () => {
  const windows = await launch("");
  await windows.updates.check();
  expect(windows.updates.snapshot().canDownload).toBe(false);
  await windows.updates.download(version, 1);
  const { updates } = await start();
  await updates.check();
  for (const args of [
    [version, 1],
    [version, "2"],
    ["1.2.4", 2],
    [{}, 2],
    [version, 2.1],
    [version, Infinity],
  ])
    await updates.download(...(args as [unknown, unknown]));
  expect(feed.image).not.toHaveBeenCalled();
  await Promise.all([updates.download(version, 2), updates.download(version, 2), updates.check()]);
  expect(feed.image).toHaveBeenCalledOnce();
  expect(feed.check).toHaveBeenCalledTimes(3);
  expect(restart).toHaveBeenCalledExactlyOnceWith(next);
  expect(readFileSync(next)).toEqual(bytes);
  expect(lstatSync(next).mode & 0o777).toBe(0o700);
  expect(store.read().attempt?.pending).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
  await launch(next, version);
  expect(refresh).toHaveBeenCalledOnce();
  expect(store.read()).toEqual({ automatic: true, installed: version });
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
  "collision",
  "race",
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
  if (failure === "collision") writeFileSync(next, "other");
  if (failure === "restart")
    restart.mockImplementationOnce(() => {
      throw Error();
    });
  feed.image.mockImplementationOnce(async (_offer, _signal, receive) => {
    if (failure === "late") updates.cancel();
    if (failure === "lost") other.detach();
    if (failure === "disk") throw Error("disk");
    if (failure === "readonly") chmodSync(root, 0o500);
    if (failure === "race") writeFileSync(next, "other");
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
  if (failure === "collision" || failure === "race") {
    expect(readFileSync(next, "utf8")).toBe("other");
    expect(updates.snapshot().reason).toBe("exists");
  } else expect(existsSync(next)).toBe(false);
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
  expect(await recover(linuxImage(old, process.getuid!()), store, running, () => true)).toBe(
    "normal",
  );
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

test("only the verified image with a loaded page refreshes the managed launcher in a temporary home", async () => {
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
  const { updates } = await start();
  await updates.download(version, 1);
  expect(readFileSync(entry, "utf8")).toBe(previous);
  await launch(next, version, false);
  expect(readFileSync(entry, "utf8")).toBe(previous);
  await launch(next, "1.2.5");
  expect(readFileSync(entry, "utf8")).toBe(previous);
  await launch(next, version);
  expect(readFileSync(entry, "utf8")).toContain('Exec="' + next + '" %U');
  expect(readFileSync(old, "utf8")).toBe("previous");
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
