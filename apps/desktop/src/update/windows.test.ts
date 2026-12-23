import type { BrowserWindow, IpcMain } from "electron";
import { startInstance } from "../instance";
import { updateBridge } from "./bridge";
import { updates } from "./channels";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { keyNames, releaseKind } from "../../../../scripts/release-manifest";
import { testSignature } from "../../../../scripts/test-release-signature";
import { platformFor } from "../platform";
import type { Spawn } from "../ssh/run-limited";
import { Updates } from "./controller";
import { type Handoff } from "./images";
import { writeInventory } from "./inventory";
import { UpdateStore } from "./store";
import { applyWindows, extractInstaller, type WindowsUpdate } from "./windows";
import { WindowsInstall, inside } from "./windows-selection";

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    mkdirSync: vi.fn(fs.mkdirSync),
    renameSync: vi.fn(fs.renameSync),
    unlinkSync: vi.fn(fs.unlinkSync),
  };
});

const digest = (data: string) => createHash("sha256").update(data).digest("hex");
const key = testSignature(Buffer.alloc(0)).keyText;
const first = "1.0.0";
const next = "1.1.0";
const exe = "Whaleshark.exe";
const bytes = "installer";
function list(version: string) {
  return JSON.stringify({
    version,
    files: Object.fromEntries(
      ["arm64", "x64"].map((arch) => [
        "linux-" + arch,
        {
          name: "whaleshark-server-" + version + "-linux-" + arch + ".tar.gz",
          size: 1,
          sha256: "a".repeat(64),
        },
      ]),
    ),
  });
}
const offer = (version = next) => ({
  version,
  digest: digest(bytes),
  serverDigest: digest(list(version)),
});
let home: string;
let root: string;
let store: UpdateStore;
let initial: WindowsInstall;
const restart = vi.fn();
const instances: Updates[] = [];
const nightlyKey = testSignature(Buffer.alloc(0), "nightly").keyText;
async function payload(
  folder: string,
  version: string,
  carried = releaseKind(version) === "nightly" ? nightlyKey : key,
) {
  const resources = join(folder, "resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(folder, exe), version);
  writeFileSync(join(resources, "app.asar"), "archive");
  writeFileSync(join(resources, "whaleshark-askpass.exe"), "helper");
  writeFileSync(join(resources, keyNames[releaseKind(version)]), carried);
  writeFileSync(join(resources, "server-release.json"), list(version));
  await writeInventory(folder, version);
}
function reopen(version = first, token?: string) {
  return new WindowsInstall(
    root,
    key,
    version,
    version === first ? join(root, exe) : join(root, "update-" + version, version, exe),
    token,
  );
}
function windows(install = initial, version = next) {
  return {
    install,
    local: vi.fn(async () => true),
    extract: vi.fn<WindowsUpdate["extract"]>(async (path) => {
      expect(readFileSync(path, "utf8")).toBe(bytes);
      await payload(join(dirname(path), version), version);
    }),
  };
}
function actions(): Handoff {
  return {
    receive: async (receive) => receive(Buffer.from(bytes), bytes.length, bytes.length),
    quiet: async () => {},
    verifying: () => {},
    progress: () => {},
    guard: () => true,
    restart,
  };
}
const signal = new AbortController().signal;
beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "win-"));
  root = join(home, "AppData", "Local", "Programs", "Whaleshark");
  await payload(root, first);
  writeFileSync(join(root, "Uninstall Whaleshark.exe"), "uninstaller");
  store = new UpdateStore(join(home, "profile"));
  initial = reopen();
  restart.mockReset();
});
afterEach(() => {
  for (const instance of instances.splice(0)) instance.stop();
  vi.useRealTimers();
  vi.mocked(renameSync).mockReset();
  vi.mocked(unlinkSync).mockReset();
  vi.mocked(mkdirSync).mockReset();
  expect(readFileSync(join(root, exe), "utf8")).toBe(first);
  rmSync(home, { recursive: true, force: true });
});

test("only a loaded candidate commits, and the stable entry follows three successive updates", async () => {
  let current = initial;
  for (const version of [next, "1.2.0", "999.999.999"]) {
    const before = reopen().target();
    const selection = existsSync(initial.selection) ? readFileSync(initial.selection) : undefined;
    await applyWindows(
      windows(current, version),
      store,
      offer(version),
      signal,
      actions(),
      bytes.length,
    );
    expect(reopen().target()).toBe(before);
    if (selection) expect(readFileSync(initial.selection)).toEqual(selection);
    else expect(existsSync(initial.selection)).toBe(false);
    const { token } = store.read().windows!;
    const path = join(initial.payload(version), exe);
    expect(restart).toHaveBeenLastCalledWith(path, token);
    expect(readdirSync(initial.container(version)).sort()).toEqual([version, "verified"].sort());
    for (const wrong of [undefined, "wrong"])
      expect(() => reopen(version, wrong).recover(store, () => true)).toThrow();
    const candidate = reopen(version, token);
    expect(() => candidate.recover(store, () => false)).toThrow();
    expect(reopen().target()).toBe(before);
    expect(candidate.recover(store, () => true)).toBe("installed");
    expect(reopen().target()).toBe(path);
    expect(reopen(version).target()).toBeUndefined();
    expect(readFileSync(current.running, "utf8")).toBe(current.version);
    expect(store.read().windows).toBeUndefined();
    current = candidate;
  }
  expect(existsSync(initial.container(next))).toBe(false);
  expect(existsSync(initial.container("1.2.0"))).toBe(true);
});

test("a version that could not be removed goes at the next start, and the one before stays", async () => {
  let current = initial;
  for (const version of [next, "1.2.0", "1.3.0"]) {
    await applyWindows(windows(current, version), store, offer(version), signal, actions());
    const { token } = store.read().windows!;
    if (version === "1.3.0") writeFileSync(join(initial.payload(next), "open"), "");
    current = reopen(version, token);
    expect(current.recover(store, () => true)).toBe("installed");
  }
  expect(existsSync(initial.container(next))).toBe(true);
  expect(reopen("1.3.0").recover(store, () => true)).toBe("normal");
  expect(existsSync(initial.container(next))).toBe(true);
  unlinkSync(join(initial.payload(next), "open"));
  expect(reopen("1.3.0").recover(store, () => true)).toBe("normal");
  expect(existsSync(initial.container(next))).toBe(false);
  expect(existsSync(initial.container("1.2.0"))).toBe(true);
  expect(existsSync(initial.entry)).toBe(true);
});

test("a nightly install moves only to a newer nightly that carries the same nightly key", async () => {
  const folder = join(home, "AppData", "Local", "Nightly", "Whaleshark");
  const start = "0.0.1-nightly.20261221.1";
  const later = "0.0.1-nightly.20261222.1";
  await payload(folder, start);
  writeFileSync(join(folder, "Uninstall Whaleshark.exe"), "uninstaller");
  const open = (version = start, token?: string) =>
    new WindowsInstall(
      folder,
      nightlyKey,
      version,
      version === start ? join(folder, exe) : join(folder, "update-" + version, version, exe),
      token,
    );
  expect(() => new WindowsInstall(folder, key, start, join(folder, exe))).toThrow();
  const install = open();
  for (const version of [next, "0.0.2", "0.0.1-nightly.20261220.9", start])
    await expect(
      applyWindows(windows(install, version), store, offer(version), signal, actions()),
    ).rejects.toThrow();
  const other = testSignature(Buffer.alloc(0), "nightly").keyText;
  const foreign = {
    ...windows(install, later),
    extract: vi.fn<WindowsUpdate["extract"]>(async (path) => {
      await payload(join(dirname(path), later), later, other);
    }),
  };
  await expect(
    applyWindows(foreign, store, offer(later), signal, actions(), bytes.length),
  ).rejects.toThrow();
  expect(restart).not.toHaveBeenCalled();
  expect(existsSync(install.container(later))).toBe(false);
  await applyWindows(windows(install, later), store, offer(later), signal, actions(), bytes.length);
  const path = join(install.payload(later), exe);
  const { token } = store.read().windows!;
  expect(restart).toHaveBeenCalledExactlyOnceWith(path, token);
  expect(open(later, token).recover(store, () => true)).toBe("installed");
  expect(open().target()).toBe(path);
  expect(store.read()).toMatchObject({ installed: later });
});

test.each(["restart", "preload", "commit", "changed", "interrupted"])(
  "an interrupted %s leaves the entry pointing to the old app",
  async (failure) => {
    if (failure === "restart")
      restart.mockImplementation(() => {
        throw Error();
      });
    const update = applyWindows(windows(), store, offer(), signal, actions());
    if (failure === "restart") await expect(update).rejects.toThrow();
    else {
      await update;
      const candidate = reopen(next, store.read().windows!.token);
      if (failure === "commit")
        vi.mocked(renameSync).mockImplementationOnce(() => {
          throw Error("disk");
        });
      if (failure === "changed") writeFileSync(candidate.running, "other");
      if (failure !== "interrupted")
        expect(() => candidate.recover(store, () => failure !== "preload")).toThrow();
    }
    expect(reopen().target()).toBeUndefined();
    expect(reopen().recover(store, () => true)).toBe(
      failure === "restart" ? "normal" : "interrupted",
    );
    expect(store.read().windows).toBeUndefined();
    if (failure === "changed") {
      const stage = readdirSync(root).find((name) => name.startsWith(".stage-"))!;
      expect(readFileSync(join(root, stage, next, exe), "utf8")).toBe("other");
      await applyWindows(windows(), store, offer(), signal, actions());
      expect(restart).toHaveBeenCalledTimes(2);
    } else {
      expect(existsSync(initial.container(next))).toBe(false);
      restart.mockReset();
      await applyWindows(windows(), store, offer(), signal, actions());
      expect(restart).toHaveBeenCalledOnce();
    }
  },
);

test.each([
  "digest",
  "empty",
  "oversize",
  "switched",
  "same size",
  "network",
  "cancel",
  "active",
  "collision",
  "disk",
  "stale",
])("rejects %s before extraction", async (failure) => {
  const update = windows();
  const abort = new AbortController();
  const chosen = offer();
  const handoff = actions();
  if (failure === "network") update.local.mockResolvedValue(false);
  if (failure === "digest") chosen.digest = digest("other");
  if (failure === "empty") {
    chosen.digest = digest("");
    handoff.receive = async () => {};
  }
  if (failure === "collision") mkdirSync(initial.container(next));
  if (failure === "disk")
    vi.mocked(renameSync).mockImplementationOnce(() => {
      throw Error();
    });
  if (failure === "stale") chosen.version = first;
  handoff.verifying = () => {
    const path = join(root, ".stage-" + store.read().windows!.token, "stage.exe");
    if (failure === "cancel") abort.abort();
    if (failure === "active")
      writeFileSync(initial.selection, JSON.stringify({ active: next, previous: first }));
    if (failure === "switched") {
      renameSync(path, path + ".old");
      writeFileSync(path, bytes);
    }
    if (failure === "same size") writeFileSync(path, bytes.toUpperCase());
  };
  await expect(
    applyWindows(
      update,
      store,
      chosen,
      abort.signal,
      handoff,
      failure === "oversize" ? bytes.length - 1 : bytes.length,
    ),
  ).rejects.toThrow();
  expect(update.extract).not.toHaveBeenCalled();
  expect(restart).not.toHaveBeenCalled();
  if (failure === "switched") {
    const stage = readdirSync(root).find((name) => name.startsWith(".stage-"))!;
    expect(readFileSync(join(root, stage, "stage.exe"), "utf8")).toBe(bytes);
  }
});

test.each(["extraction", "list", "missing", "collision", "cancel", "replaced", "journal"])(
  "rejects %s after starting the child",
  async (failure) => {
    const update = windows();
    const extract = update.extract.getMockImplementation()!;
    const abort = new AbortController();
    const chosen = offer();
    update.extract.mockImplementation(async (path, signal) => {
      if (failure === "extraction") throw Error();
      if (failure === "missing") return;
      await extract(path, signal);
      if (failure === "collision") mkdirSync(initial.container(next));
      if (failure === "cancel") abort.abort();
      if (failure === "replaced") renameSync(dirname(path), join(home, "moved"));
      if (failure === "journal") store.save({ windows: undefined });
    });
    if (failure === "list") chosen.serverDigest = digest("wrong");
    await expect(applyWindows(update, store, chosen, abort.signal, actions())).rejects.toThrow();
    expect(update.extract).toHaveBeenCalledOnce();
    expect(restart).not.toHaveBeenCalled();
    expect(reopen().target()).toBeUndefined();
  },
);

test("the active selection refuses malformed, linked, oversized and unverified targets", () => {
  for (const text of [
    "{}",

    ...["../a", "1.01.0", first, next].map((active) => JSON.stringify({ active, previous: first })),
  ]) {
    writeFileSync(initial.selection, text);
    expect(() => reopen().target()).toThrow();
  }
  writeFileSync(initial.selection, "!".repeat(1024));
  expect(() => initial.read()).toThrow(SyntaxError);
  writeFileSync(initial.selection, "!".repeat(1025));
  expect(() => initial.read()).toThrow("Expected a small regular file");
  unlinkSync(initial.selection);
  symlinkSync(initial.entry, initial.selection);
  expect(() => reopen()).toThrow();
  expect(inside("/" + "a".repeat(32766))).toHaveLength(32767);
  expect(() => inside("/" + "a".repeat(32767))).toThrow();
});

test("the Windows controller waits for both pages before download and restart and refuses replay", async () => {
  const update = windows();
  const { app, feed } = controller(update);
  let waited!: () => void;
  const waiting = new Promise<void>((resolve) => {
    waited = resolve;
  });
  const one = app.page(
    () => true,
    (state) => {
      if (state.kind === "waiting" && update.extract.mock.calls.length) waited();
    },
  );
  const two = app.page(
    () => true,
    () => {},
  );
  await app.loaded(() => {});
  await app.check();
  expect(app.snapshot().canDownload).toBe(true);
  await app.download(next, 2);
  expect(feed.image).not.toHaveBeenCalled();
  one.busy("dictation", true);
  two.busy("upload", true);
  const extract = update.extract.getMockImplementation()!;
  update.extract.mockImplementation(async (path, signal) => {
    one.busy("upload", true);
    await extract(path, signal);
  });
  const attempt = app.download(next, 1);
  await app.download(next, 1);
  expect(app.snapshot().kind).toBe("waiting");
  one.busy("dictation", false);
  await Promise.resolve();
  expect(feed.image).not.toHaveBeenCalled();
  two.busy("upload", false);
  await waiting;
  expect(restart).not.toHaveBeenCalled();
  one.busy("upload", false);
  await attempt;
  expect(restart).toHaveBeenCalledOnce();
  expect(one.busy("upload", true)).toBe(false);
  expect(feed.image).toHaveBeenCalledOnce();
});

test.each(["success", "blocked", "nonzero", "timeout", "cancel"])(
  "the staging child has fixed arguments and a private environment (%s)",
  async (result) => {
    vi.useFakeTimers();
    const platform = platformFor("win32", { localDrives: () => new Set(["C"]) });
    if (platform.name !== "windows") throw Error();
    const child = Object.assign(new EventEmitter(), {
      kill: vi.fn(() => child.emit("close", null)),
      exitCode: null,
      signalCode: null,
    });
    const spawn = vi.fn(() => child);
    const abort = new AbortController();
    const path = join(root, "stage.exe");
    const env = {
      SystemRoot: "C:\\Windows",
      USERPROFILE: home,
      LOCALAPPDATA: join(home, "AppData", "Local"),
    };
    const promise = extractInstaller(
      path,
      abort.signal,
      platform,
      { ...env, NODE_OPTIONS: "override", ELECTRON_RUN_AS_NODE: "1", PATH: "other" },
      spawn as unknown as Spawn,
    );
    expect(spawn).toHaveBeenCalledExactlyOnceWith(path, ["/S", "/WHALESHARK-STAGE"], {
      shell: false,
      windowsHide: true,
      windowsVerbatimArguments: false,
      detached: false,
      cwd: root,
      stdio: "ignore",
      env: { ...env, TEMP: root, TMP: root },
    });
    if (result === "timeout") {
      vi.advanceTimersByTime(299999);
      expect(child.kill).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
    } else if (result === "cancel") abort.abort();
    else if (result === "blocked") child.emit("error", Error());
    else child.emit("close", result === "success" ? 0 : 1);
    if (result === "success") await expect(promise).resolves.toBeUndefined();
    else await expect(promise).rejects.toThrow();
    expect(child.kill).toHaveBeenCalledTimes(result === "timeout" || result === "cancel" ? 1 : 0);
  },
);

test.each(["download", "extracted", "before rename", "after rename"])(
  "recover only the owned files after interruption during %s",
  async (step) => {
    const update = windows();
    const handoff = actions();
    const unrelated = join(root, ".stage-00000000-0000-0000-0000-000000000000");
    mkdirSync(unrelated);
    const recover = () => {
      expect(reopen().target()).toBeUndefined();
      expect(reopen().recover(store, () => true)).toBe("interrupted");
      expect(store.read().windows).toBeUndefined();
      expect(existsSync(unrelated)).toBe(true);
    };
    if (step === "download")
      handoff.receive = async (receive) => {
        await receive(Buffer.from("half"), 4, bytes.length);
        recover();
        throw Error();
      };
    if (step === "extracted") {
      const extract = update.extract.getMockImplementation()!;
      update.extract.mockImplementation(async (path, signal) => {
        await extract(path, signal);
        recover();
      });
    }
    if (step === "before rename") {
      const save = store.save.bind(store);
      vi.spyOn(store, "save").mockImplementation((change) => {
        save(change);
        if (change.windows?.inventory) recover();
      });
    }
    if (step === "after rename")
      restart.mockImplementation(() => {
        recover();
        throw Error();
      });
    await expect(applyWindows(update, store, offer(), signal, handoff)).rejects.toThrow();
    expect(readdirSync(root).filter((name) => name.startsWith(".stage-"))).toEqual([
      ".stage-00000000-0000-0000-0000-000000000000",
    ]);
    expect(existsSync(initial.container(next))).toBe(false);
    expect(reopen().target()).toBeUndefined();
  },
);

test("a stale launch cannot activate over a changed selection and a failed settings write cannot undo activation", async () => {
  await applyWindows(windows(), store, offer(), signal, actions());
  const candidate = reopen(next, store.read().windows!.token);
  writeFileSync(initial.selection, JSON.stringify({ active: "1.0.1", previous: first }));
  expect(() => candidate.recover(store, () => true)).toThrow();
  unlinkSync(initial.selection);
  vi.spyOn(store, "save").mockImplementationOnce(() => {
    throw Error("disk");
  });
  expect(candidate.recover(store, () => true)).toBe("installed");
  expect(reopen().target()).toBe(candidate.running);
  expect(reopen(next).recover(store, () => true)).toBe("installed");
  expect(store.read().windows).toBeUndefined();
});

test("the platform requires a local drive and a recognised per-user install", async () => {
  const platform = platformFor("win32", { localDrives: () => new Set(["C"]) });
  if (platform.name !== "windows") throw Error();
  expect(await platform.localInstall("C:\\app", {}, signal)).toBe(true);
  expect(await platform.localInstall("Z:\\app", {}, signal)).toBe(false);
  mkdirSync(join(root, "server"));
  expect(() => reopen()).toThrow();
  rmSync(join(root, "server"), { recursive: true });
  unlinkSync(join(root, "Uninstall Whaleshark.exe"));
  expect(() => reopen()).toThrow();
});

test("verify installed bytes before receiving the installer", async () => {
  writeFileSync(join(root, "other.exe"), "other");
  expect(() => initial.current()).toThrow();
  unlinkSync(join(root, "other.exe"));
  writeFileSync(join(root, "resources/app.asar"), "changed");
  const handoff = actions();
  const receive = vi.spyOn(handoff, "receive");
  await expect(applyWindows(windows(), store, offer(), signal, handoff)).rejects.toThrow();
  expect(receive).not.toHaveBeenCalled();
});

test("a change during the pending write prevents restart", async () => {
  const save = store.save.bind(store);
  vi.spyOn(store, "save").mockImplementation((change) => {
    save(change);
    if (change.windows?.inventory)
      writeFileSync(
        join(root, ".stage-" + change.windows.token, next, "resources/app.asar"),
        "changed",
      );
  });
  await expect(applyWindows(windows(), store, offer(), signal, actions())).rejects.toThrow();
  expect(restart).not.toHaveBeenCalled();
});

test.each(["missing executable", "temporary failure", "second update"])(
  "retry after interrupted cleanup (%s)",
  async (kind) => {
    let current = initial;
    const version = kind === "second update" ? "1.2.0" : next;
    if (kind === "second update") {
      await applyWindows(windows(), store, offer(), signal, actions());
      current = reopen(next, store.read().windows!.token);
      current.recover(store, () => true);
    }
    await applyWindows(windows(current, version), store, offer(version), signal, actions());
    const target = join(initial.payload(version), exe);
    if (kind === "temporary failure")
      vi.mocked(unlinkSync).mockImplementationOnce(() => {
        throw Error("busy");
      });
    else unlinkSync(target);
    expect(reopen(current.version).recover(store, () => true)).toBe("interrupted");
    expect(reopen().target() ?? initial.entry).toBe(current.running);
    await applyWindows(
      windows(reopen(current.version), version),
      store,
      offer(version),
      signal,
      actions(),
    );
    expect(readFileSync(target, "utf8")).toBe(version);
  },
);

test("a crash immediately after stage creation is reported on reopening", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  let result: string | undefined;
  vi.mocked(mkdirSync).mockImplementation((path, options) => {
    const created = fs.mkdirSync(path, options);
    if (String(path).startsWith(join(root, ".stage-"))) {
      result = reopen().recover(store, () => true);
      throw Error("crash");
    }
    return created;
  });
  await expect(applyWindows(windows(), store, offer(), signal, actions())).rejects.toThrow();
  expect(result).toBe("interrupted");
});

function controller(update: WindowsUpdate, eligible = () => true) {
  const feed = {
    check: vi.fn(async () => offer()),
    image: vi.fn(
      async (_offer: unknown, _signal: AbortSignal, receive: Parameters<Handoff["receive"]>[0]) =>
        actions().receive(receive),
    ),
  };
  const app = new Updates({
    version: update.install.version,
    store,
    feed,
    windows: update,
    eligible,
    restart,
  });
  instances.push(app);
  return { app, feed };
}

test("a pending update remains visible when the drive check fails", async () => {
  await applyWindows(windows(), store, offer(), signal, actions());
  const update = windows(reopen());
  update.local.mockResolvedValue(false);
  const { app } = controller(update);
  await app.loaded(() => {});
  expect(app.snapshot()).toMatchObject({ canDownload: false, problem: "interrupted" });
  expect(store.read().windows).toBeDefined();
});

test("a failed preload releases the candidate instance and returns to the working client once", async () => {
  await applyWindows(windows(), store, offer(), signal, actions());
  restart.mockClear();
  const candidate = reopen(next, store.read().windows!.token);
  const { app } = controller(windows(candidate));
  let locked = false;
  const start = () =>
    startInstance(
      {
        commandLine: { hasSwitch: () => false, getSwitchValue: () => "", appendSwitch: vi.fn() },
        setPath: vi.fn(),
        getPath: () => home,
        setDesktopName: vi.fn(),
        setAppUserModelId: vi.fn(),
        on: vi.fn(),
        requestSingleInstanceLock: () => {
          if (locked) return false;
          locked = true;
          return true;
        },
      },
      { kind: "default" },
      () => undefined,
      () => {
        throw Error("second instance");
      },
      platformFor("win32"),
    );
  start();
  expect(start).toThrow("second instance");
  const ipc = Object.assign(new EventEmitter(), { handle: vi.fn() });
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: {},
    isDestroyed: () => false,
    isLoadingMainFrame: () => false,
    send: vi.fn(),
  });
  const window = { webContents: contents, isDestroyed: () => false };
  updateBridge(ipc as unknown as IpcMain, app)(window as unknown as BrowserWindow);
  contents.emit("did-navigate");
  const event = { sender: contents, senderFrame: contents.mainFrame, returnValue: undefined };
  ipc.emit(updates.attach, event);
  expect(event.returnValue).toBe(1);
  contents.emit("preload-error");
  contents.emit("did-finish-load");
  restart.mockImplementation(() => {
    locked = false;
  });
  await app.loaded(() => {});
  expect(restart).toHaveBeenCalledExactlyOnceWith(initial.entry);
  expect(reopen().target()).toBeUndefined();
  start();
  const working = controller(windows(reopen())).app;
  working.page(
    () => true,
    () => {},
  );
  await working.loaded(() => {});
  expect(working.snapshot()).toMatchObject({ canDownload: true, problem: "interrupted" });
  expect(restart).toHaveBeenCalledOnce();
});

test("eligibility lost after checking prevents the Windows transfer", async () => {
  const { app, feed } = controller(windows(), () => false);
  app.page(
    () => true,
    () => {},
  );
  await app.loaded(() => {});
  await app.check();
  await app.download(next, 1);
  expect(feed.image).not.toHaveBeenCalled();
  expect(app.snapshot().kind).toBe("failed");
});

test.each(["stream", "declared", "short", "count", "extra", "swapped"])(
  "reject an invalid installer transfer or stage (%s)",
  async (kind) => {
    const update = windows();
    const handoff = actions();
    const progress = vi.spyOn(handoff, "progress");
    handoff.receive = async (receive) =>
      receive(
        Buffer.from(bytes),
        bytes.length + (kind === "count" ? 1 : 0),
        kind === "stream"
          ? undefined
          : bytes.length + (kind === "short" || kind === "declared" ? 1 : 0),
      );
    if (kind === "extra")
      handoff.verifying = () =>
        writeFileSync(join(root, ".stage-" + store.read().windows!.token, "extra"), "keep");
    if (kind === "swapped") {
      const extract = update.extract.getMockImplementation()!;
      update.extract.mockImplementation(async (path, signal) => {
        await extract(path, signal);
        renameSync(path, join(home, "original"));
        writeFileSync(path, bytes);
      });
    }
    const limit =
      kind === "stream" ? bytes.length - 1 : kind === "short" ? bytes.length + 1 : bytes.length;
    await expect(applyWindows(update, store, offer(), signal, handoff, limit)).rejects.toThrow();
    if (["count", "declared", "stream"].includes(kind)) expect(progress).not.toHaveBeenCalled();
    expect(update.extract).toHaveBeenCalledTimes(kind === "swapped" ? 1 : 0);
    expect(restart).not.toHaveBeenCalled();
  },
);

test.each(["root", "folder", "token"] as const)(
  "activation requires the original %s",
  async (field) => {
    await applyWindows(windows(), store, offer(), signal, actions());
    const attempt = store.read().windows!;
    const candidate = reopen(next, attempt.token);
    store.save({
      windows: {
        ...attempt,
        [field]: field === "token" ? "00000000-0000-0000-0000-000000000000" : "9:8:7",
      },
    });
    expect(() => candidate.recover(store, () => true)).toThrow();
    expect(reopen().target()).toBeUndefined();
    if (field === "folder") {
      initial.recover(store, () => true);
      expect(readFileSync(candidate.running, "utf8")).toBe(next);
    }
  },
);

test("a busy candidate folder retains its ownership record until a fresh retry", async () => {
  await applyWindows(windows(), store, offer(), signal, actions());
  const attempt = store.read().windows;
  vi.mocked(renameSync).mockImplementationOnce(() => {
    throw Error("locked");
  });
  expect(reopen().recover(store, () => true)).toBe("interrupted");
  expect(store.read().windows).toEqual(attempt);
  await applyWindows(windows(), store, offer(), signal, actions());
  expect(store.read().windows?.token).not.toBe(attempt?.token);
  expect(restart).toHaveBeenCalledTimes(2);
});

test("a missing receipt cannot reserve the version after an interrupted launch", async () => {
  await applyWindows(windows(), store, offer(), signal, actions());
  unlinkSync(join(initial.container(next), "verified"));
  expect(reopen().recover(store, () => true)).toBe("interrupted");
  await applyWindows(windows(), store, offer(), signal, actions());
  expect(restart).toHaveBeenCalledTimes(2);
});

test("a sibling added during extraction prevents handoff and survives cleanup", async () => {
  const update = windows();
  const extract = update.extract.getMockImplementation()!;
  let extra = "";
  update.extract.mockImplementation(async (path, signal) => {
    await extract(path, signal);
    extra = join(dirname(path), "extra");
    writeFileSync(extra, "keep");
  });
  await expect(applyWindows(update, store, offer(), signal, actions())).rejects.toThrow();
  expect(restart).not.toHaveBeenCalled();
  expect(readFileSync(extra, "utf8")).toBe("keep");
});

test("a crash after deleting the first candidate file permits a fresh download", async () => {
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  await applyWindows(windows(), store, offer(), signal, actions());
  const attempt = store.read().windows!;
  let removed = "";
  vi.mocked(unlinkSync).mockImplementationOnce((path) => {
    fs.unlinkSync(path);
    removed = String(path);
    throw Error("interrupted");
  });
  vi.spyOn(store, "save").mockImplementationOnce(() => {
    throw Error("interrupted");
  });
  expect(() => reopen().recover(store, () => true)).toThrow("interrupted");
  expect(removed).toBe(join(root, ".stage-" + attempt.token, next, exe));
  expect(store.read().windows).toEqual(attempt);
  expect(reopen().recover(store, () => true)).toBe("interrupted");
  expect(existsSync(join(root, ".stage-" + attempt.token))).toBe(false);
  await applyWindows(windows(reopen()), store, offer(), signal, actions());
  expect(restart).toHaveBeenCalledTimes(2);
});
