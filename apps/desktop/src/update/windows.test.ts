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
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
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
async function payload(folder: string, version: string) {
  const resources = join(folder, "resources");
  mkdirSync(resources, { recursive: true });
  writeFileSync(join(folder, exe), version);
  writeFileSync(join(resources, "app.asar"), "archive");
  writeFileSync(join(resources, "whaleshark-askpass.exe"), "helper");
  writeFileSync(join(resources, "release-key.pub"), key);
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
    if (failure === "changed")
      expect(readFileSync(join(initial.payload(next), exe), "utf8")).toBe("other");
    else {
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
      if (failure === "replaced") renameSync(dirname(path), dirname(path) + ".old");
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
    "x".repeat(1025),
    ...["../a", "1.01.0", first, next].map((active) => JSON.stringify({ active, previous: first })),
  ]) {
    writeFileSync(initial.selection, text);
    expect(() => reopen().target()).toThrow();
  }
  unlinkSync(initial.selection);
  symlinkSync(initial.entry, initial.selection);
  expect(() => reopen()).toThrow();
  expect(inside("/" + "a".repeat(32766))).toHaveLength(32767);
  expect(() => inside("/" + "a".repeat(32767))).toThrow();
});

test("the Windows controller waits for both pages before download and restart and refuses replay", async () => {
  const update = windows();
  const feed = {
    check: vi.fn(async () => offer()),
    image: vi.fn(
      async (_offer: unknown, _signal: AbortSignal, receive: Parameters<Handoff["receive"]>[0]) =>
        actions().receive(receive),
    ),
  };
  const app = new Updates({
    version: first,
    store,
    feed,
    windows: update,
    eligible: () => true,
    restart,
  });
  instances.push(app);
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
    const unrelated = join(root, ".stage-unrelated");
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
      ".stage-unrelated",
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
