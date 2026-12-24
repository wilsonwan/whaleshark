import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  renameSync,
  opendirSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { dirname } from "node:path";
import { limits } from "../../../../scripts/release-manifest";
import type { Platform } from "../platform";
import type { Spawn } from "../ssh/run-limited";
import { newer, type Offer } from "./feed";
import { Collision, Mismatch, type Handoff } from "./images";
import { identity } from "./installation";
import { verifyInventory, verifyInventorySync } from "./inventory";
import type { UpdateStore, WindowsAttempt } from "./store";
import { showVersion } from "./windows-list";
import { directory, inside, regular, WindowsInstall } from "./windows-selection";

export function extractInstaller(
  path: string,
  signal: AbortSignal,
  platform: Extract<Platform, { name: "windows" }>,
  environment: NodeJS.ProcessEnv,
  start: Spawn = spawn,
) {
  signal.throwIfAborted();
  const cwd = dirname(path);
  const { SystemRoot, USERPROFILE, LOCALAPPDATA } = environment;
  return new Promise<void>((resolve, reject) => {
    const child = start(path, ["/S", "/WHALESHARK-STAGE"], {
      ...platform.child,
      cwd,
      stdio: "ignore",
      env: { SystemRoot, USERPROFILE, LOCALAPPDATA, TEMP: cwd, TMP: cwd },
    });
    let stopped = false;
    function stop() {
      if (stopped) return;
      stopped = true;
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }
    const timer = setTimeout(stop, 300000);
    signal.addEventListener("abort", stop, { once: true });
    function finish(code: number | null) {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (code === 0 && !stopped && !signal.aborted) resolve();
      else reject(Error());
    }
    child.once("error", () => finish(null));
    child.once("close", finish);
  });
}

export interface WindowsUpdate {
  install: WindowsInstall;
  local: (signal: AbortSignal) => Promise<boolean>;
  extract: (path: string, signal: AbortSignal) => Promise<void>;
  /** Shows the version that runs in Windows' list of apps. */
  list?: () => Promise<void>;
}

async function verifyInstaller(
  path: string,
  attempt: WindowsAttempt,
  size: number,
  digest: string,
  signal: AbortSignal,
) {
  const before = regular(path);
  if (!size || before.size !== BigInt(size) || identity(before) !== attempt.installer)
    throw new Mismatch();
  const file = await open(path, "r");
  try {
    if (identity(await file.stat({ bigint: true })) !== attempt.installer) throw Error();
    const hash = createHash("sha256");
    const buffer = Buffer.alloc(1024 * 1024);
    for (let left = size; left > 0;) {
      signal.throwIfAborted();
      const { bytesRead } = await file.read(buffer, 0, Math.min(left, buffer.length), null);
      if (!bytesRead) throw new Mismatch();
      hash.update(buffer.subarray(0, bytesRead));
      left -= bytesRead;
    }
    if (hash.digest("hex") !== digest) throw new Mismatch();
  } finally {
    await file.close();
  }
  const after = regular(path);
  if (
    identity(after) !== attempt.installer ||
    after.size !== before.size ||
    after.ctimeNs !== before.ctimeNs ||
    after.mtimeNs !== before.mtimeNs
  )
    throw new Mismatch();
}

function stageContents(folder: string, ...names: string[]) {
  const expected = new Set(names);
  const entries = opendirSync(folder);
  try {
    for (let entry = entries.readSync(); entry; entry = entries.readSync()) {
      if (!expected.delete(entry.name)) throw new Collision();
    }
    if (expected.size) throw Error();
  } finally {
    entries.closeSync();
  }
}

export async function applyWindows(
  windows: WindowsUpdate,
  store: UpdateStore,
  offer: Offer,
  signal: AbortSignal,
  actions: Handoff,
  limit = limits.windows,
) {
  const { install } = windows;
  const { version, serverDigest } = offer;
  if (!newer(version, install.version) || !serverDigest || !(await windows.local(signal)))
    throw Error();
  signal.throwIfAborted();
  install.current();
  const pending = store.read().windows;
  if (pending) {
    if (pending.source !== install.version || pending.root !== install.id) throw Error();
    install.abandon(store, pending);
    if (store.read().windows) throw Error();
  }
  const destination = install.container(version);
  const token = randomUUID();
  const stage = inside(install.root, ".stage-" + token);
  const path = inside(stage, "stage.exe");
  const output = inside(stage, version);
  function available() {
    signal.throwIfAborted();
    install.selected();
    if (lstatSync(destination, { throwIfNoEntry: false })) throw new Collision();
  }
  available();
  let attempt: WindowsAttempt = { version, source: install.version, token, root: install.id };
  store.save({ windows: attempt });
  let folder: string | undefined;
  function recorded(parent: string) {
    signal.throwIfAborted();
    if (
      directory(parent) !== folder ||
      JSON.stringify(store.read().windows) !== JSON.stringify(attempt)
    )
      throw Error();
  }
  try {
    mkdirSync(stage, { mode: 0o700 });
    folder = directory(stage);
    recorded(stage);
    const file = await open(path, "wx", 0o600);
    const hash = createHash("sha256");
    let size = 0;
    let declared: number | undefined;
    try {
      attempt = {
        ...attempt,
        folder,
        installer: identity(await file.stat({ bigint: true })),
      };
      store.save({ windows: attempt });
      await actions.receive(async (chunk, received, total) => {
        signal.throwIfAborted();
        if (!size) declared = total;
        size += chunk.length;
        if (
          size > limit ||
          received !== size ||
          total !== declared ||
          (total !== undefined && (total > limit || size > total))
        )
          throw new Mismatch();
        await file.writeFile(chunk);
        hash.update(chunk);
        actions.progress(received, total);
      });
      if (declared !== undefined && declared !== size) throw new Mismatch();
      await file.sync();
    } finally {
      await file.close();
    }
    actions.verifying();
    if (hash.digest("hex") !== offer.digest) throw new Mismatch();
    await verifyInstaller(path, attempt, size, offer.digest, signal);
    available();
    recorded(stage);
    stageContents(stage, "stage.exe");
    await windows.extract(path, signal);
    recorded(stage);
    if (identity(regular(path)) !== attempt.installer) throw Error();
    unlinkSync(path);
    stageContents(stage, version);
    let inventory: string;
    do {
      await actions.quiet();
      actions.verifying();
      if (!(await windows.local(signal))) throw Error();
      available();
      recorded(stage);
      inventory = await verifyInventory(output, version, install.key, signal, serverDigest);
      available();
      recorded(stage);
    } while (!actions.guard());
    available();
    recorded(stage);
    attempt = { ...attempt, inventory };
    store.save({ windows: attempt });
    recorded(stage);
    const receipt = openSync(inside(stage, "verified"), "wx", 0o600);
    try {
      writeFileSync(receipt, folder + "\n" + inventory);
      fsyncSync(receipt);
    } finally {
      closeSync(receipt);
    }
    available();
    renameSync(stage, destination);
    recorded(destination);
    install.current();
    stageContents(destination, version, "verified");
    if (verifyInventorySync(install.payload(version), version, install.key) !== inventory)
      throw new Mismatch();
    recorded(destination);
    await actions.restart(inside(install.payload(version), "Whaleshark.exe"), token);
  } catch (error) {
    function removeEmptyStage() {
      try {
        if (!attempt.folder && folder && directory(stage) === folder) rmdirSync(stage);
      } catch {
        return;
      }
    }
    removeEmptyStage();
    install.abandon(store, attempt);
    throw error;
  }
}

export function windowsUpdate(
  platform: Extract<Platform, { name: "windows" }>,
  copy: { key: string; version: string },
  home: string,
  token: string,
  forward: (path: string) => never,
): WindowsUpdate | undefined {
  try {
    const local = inside(home, "AppData", "Local");
    if (local.toLowerCase() !== process.env.LOCALAPPDATA?.toLowerCase()) return;
    const root = inside(local, "Programs", "Whaleshark");
    const install = new WindowsInstall(root, copy.key, copy.version, process.execPath, token);
    const target = install.target();
    if (target) forward(target);
    return {
      install,
      local: (signal) => platform.localInstall(root, process.env, signal),
      extract: (path, signal) => extractInstaller(path, signal, platform, process.env),
      list: () => showVersion(copy.version, { env: process.env, platform }),
    };
  } catch {
    return;
  }
}
