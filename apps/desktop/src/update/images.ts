import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  openSync,
  linkSync,
  lstatSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { limits, payload } from "../../../../scripts/release-manifest";
import { newer, type Offer } from "./feed";
import { identity, linuxImage, linuxPath, ownedFile, type LinuxImage } from "./installation";
import type { Receive } from "./requests";
import type { Attempt, UpdateStore } from "./store";

export class Mismatch extends Error {}
export class Collision extends Error {}
export class NotStarted extends Error {}

/** The name an image gets for good when its own has a version in it. */
export const lastingName = "Whaleshark-x86_64.AppImage";

function versioned(name: string) {
  return /\d+\.\d+\.\d+/.test(name);
}

function target(image: LinuxImage) {
  const lasting = join(image.folder, lastingName);
  return versioned(basename(image.path)) && !lstatSync(lasting, { throwIfNoEntry: false })
    ? linuxPath(lasting)
    : image.path;
}

/** Where the version before is kept until the one in its place has shown its window. `AppRun` knows this name. */
export function keptPath(path: string) {
  return join(dirname(path), `.${basename(path)}.before`);
}

function exists(path: string) {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/** Runs before checking the image's link count and before signalling the previous app. */
export function prepareBackup(path: string, store: UpdateStore, version: string) {
  const kept = keptPath(path);
  const marker = kept + ".identity";
  const { attempt } = store.read();
  if (
    !attempt?.pending ||
    identity(lstatSync(dirname(path), { bigint: true })) !== attempt.directory
  )
    return;
  const uid = process.getuid!();
  const current = identity(ownedFile(path, uid));
  const updated = current === attempt.file && version === attempt.version;
  if (updated && basename(path) === lastingName) {
    const temp = linuxPath(join(dirname(path), attempt.name));
    if (exists(temp) && identity(ownedFile(temp, uid)) === attempt.file) unlinkSync(temp);
  }
  const hasBackup = exists(kept);
  if (hasBackup === exists(marker)) return;
  const link = hasBackup ? kept : marker;
  if (identity(ownedFile(link, uid)) !== attempt.original) return;
  if (current === attempt.original) {
    unlinkSync(link);
  } else if (hasBackup && updated) {
    linkSync(kept, marker);
    writeFileSync(kept + ".tried", process.pid + "\n", { flag: "wx", mode: 0o600 });
  }
}

function place(image: LinuxImage, temp: string, destination: string) {
  if (destination !== image.path) {
    linkSync(temp, destination);
    try {
      unlinkSync(temp);
    } catch (error) {
      unlinkSync(destination);
      throw error;
    }
    return;
  }
  const kept = keptPath(image.path);
  if (exists(kept + ".tried")) throw Error();
  linkSync(image.path, kept);
  try {
    linkSync(image.path, kept + ".identity");
  } catch (error) {
    if (identity(ownedFile(kept, image.uid)) === image.original) unlinkSync(kept);
    throw error;
  }
  try {
    if (identity(ownedFile(image.path, image.uid)) !== image.original) throw Error();
    renameSync(temp, image.path);
  } catch (error) {
    forgetKept(image.path, image.uid);
    throw error;
  }
}

function recordedBackup(kept: string, uid: number) {
  const marker = kept + ".identity";
  if (!exists(marker) || !exists(kept)) return;
  const original = identity(ownedFile(kept, uid));
  if (original === identity(ownedFile(marker, uid))) return original;
}

function putBack(image: LinuxImage, destination: string, attempt: Attempt) {
  if (destination !== image.path) return cleanup(image, destination, attempt);
  match(image, image.path, attempt);
  const kept = keptPath(image.path);
  if (recordedBackup(kept, image.uid) !== image.original) throw Error();
  rmSync(kept + ".tried", { force: true });
  renameSync(kept, image.path);
  unlinkSync(kept + ".identity");
}

/** Lets the version at `path` start once more before `AppRun` brings the one before it back. */
export function forgetTry(path: string) {
  const kept = keptPath(path);
  if (recordedBackup(kept, process.getuid!())) rmSync(kept + ".tried", { force: true });
}

/** Forgets the version that was kept when the one at `path` took its place. */
export function forgetKept(path: string, uid: number) {
  const kept = keptPath(path);
  if (!recordedBackup(kept, uid)) return;
  rmSync(kept + ".tried", { force: true });
  unlinkSync(kept + ".identity");
  unlinkSync(kept);
}

function removeReplaced(image: LinuxImage, attempt: Attempt) {
  const kept = keptPath(image.path);
  for (const name of readdirSync(image.folder)) {
    const path = join(image.folder, name);
    if (path === kept) {
      if (exists(kept + ".identity")) continue;
    } else if (!versioned(name) || name.endsWith(".before.identity")) continue;
    const file = lstatSync(path, { bigint: true, throwIfNoEntry: false });
    if (!file || identity(file) !== attempt.original) continue;
    ownedFile(path, image.uid);
    unlinkSync(path);
  }
}

function match(image: LinuxImage, path: string, attempt: Attempt) {
  const stat = ownedFile(path, image.uid);
  if (
    attempt.directory !== image.directory ||
    identity(stat) !== attempt.file ||
    identity(lstatSync(image.folder, { bigint: true })) !== image.directory
  )
    throw Error();
  return stat;
}

async function verifyFile(image: LinuxImage, path: string, attempt: Attempt, signal?: AbortSignal) {
  const before = match(image, path, attempt);
  if (before.size <= 0 || before.size > limits.linux) throw new Mismatch();
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (identity(await file.stat({ bigint: true })) !== attempt.file) throw Error();
    const hash = createHash("sha256");
    const data = Buffer.alloc(1024 * 1024);
    let size = 0;
    while (size < before.size) {
      signal?.throwIfAborted();
      const { bytesRead } = await file.read(
        data,
        0,
        Math.min(data.length, Number(before.size) - size),
        null,
      );
      if (!bytesRead) throw new Mismatch();
      size += bytesRead;
      hash.update(data.subarray(0, bytesRead));
    }
    if (hash.digest("hex") !== attempt.digest) throw new Mismatch();
  } finally {
    await file.close();
  }
  const after = match(image, path, attempt);
  if (before.size !== after.size || before.mtimeNs !== after.mtimeNs) throw new Mismatch();
  return after;
}

function recorded(store: UpdateStore, attempt: Attempt) {
  const saved = store.read().attempt;
  if (!saved || JSON.stringify(saved) !== JSON.stringify(attempt)) throw Error();
}

function discard(image: LinuxImage, path: string, attempt: Attempt) {
  if (path === image.path || attempt.file === image.original) return;
  match(image, path, attempt);
  unlinkSync(path);
}

function cleanup(image: LinuxImage, path: string, attempt: Attempt) {
  try {
    discard(image, path, attempt);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && code !== "ENOENT") throw error;
  }
}

export async function recover(
  image: LinuxImage,
  store: UpdateStore,
  running: string,
  loaded: () => boolean,
  refresh: () => string | void,
) {
  const { attempt } = store.read();
  if (!attempt) return "normal";
  if (attempt.pending && image.original === attempt.file && attempt.version === running) {
    await verifyFile(image, image.path, attempt);
    recorded(store, attempt);
    if (!loaded()) throw Error();
    forgetKept(image.path, image.uid);
    if (!refresh()) removeReplaced(image, attempt);
    store.save({ attempt: undefined, installed: running });
    return "installed";
  }
  if (
    image.original === attempt.original &&
    image.directory === attempt.directory &&
    newer(attempt.version, running)
  ) {
    cleanup(image, linuxPath(join(image.folder, attempt.name)), attempt);
    for (const name of attempt.pending ? [lastingName, payload(attempt.version)[0].name] : []) {
      const placed = linuxPath(join(image.folder, name));
      const verified = await verifyFile(image, placed, attempt).catch(() => undefined);
      recorded(store, attempt);
      if (verified) cleanup(image, placed, attempt);
    }
    recorded(store, attempt);
    store.save({ attempt: undefined });
  }
  return "interrupted";
}

export interface Handoff {
  receive: (receive: Receive) => Promise<void>;
  progress: (received: number, total?: number) => void;
  quiet: () => Promise<void>;
  verifying: () => void;
  guard: () => boolean;
  /** Rejects with `NotStarted` when the new version did not start. */
  restart: (path: string, token?: string) => void | Promise<void>;
}

export async function applyImage(
  image: LinuxImage,
  store: UpdateStore,
  running: string,
  offer: Offer,
  signal: AbortSignal,
  actions: Handoff,
) {
  const { uid, directory, original } = image;
  const eligible = () => {
    signal.throwIfAborted();
    const now = linuxImage(image.path, uid);
    if (now.original !== original || now.directory !== directory || !newer(offer.version, running))
      throw Error();
  };
  eligible();
  const name = ".whaleshark-" + randomUUID() + ".part";
  const temp = linuxPath(join(image.folder, name));
  let attempt: Attempt | undefined;
  let destination: string | undefined;
  try {
    const file = await open(temp, "wx", 0o600);
    const hash = createHash("sha256");
    try {
      const stat = await file.stat({ bigint: true });
      attempt = { ...offer, name, directory, original, file: identity(stat), pending: false };
      signal.throwIfAborted();
      store.save({ attempt });
      await actions.receive(async (chunk, received, total) => {
        signal.throwIfAborted();
        await file.writeFile(chunk);
        hash.update(chunk);
        actions.progress(received, total);
      });
      await file.sync();
    } finally {
      await file.close();
    }
    signal.throwIfAborted();
    actions.verifying();
    if (hash.digest("hex") !== offer.digest) throw new Mismatch();
    let verified;
    do {
      await actions.quiet();
      actions.verifying();
      verified = await verifyFile(image, temp, attempt, signal);
      eligible();
    } while (!actions.guard());
    recorded(store, attempt);
    attempt = { ...attempt, pending: true };
    store.save({ attempt });
    recorded(store, attempt);
    const final = match(image, temp, attempt);
    if (final.nlink !== 1n || final.size !== verified.size || final.ctimeNs !== verified.ctimeNs)
      throw Error();
    const verifiedFile = openSync(
      temp,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = fstatSync(verifiedFile, { bigint: true });
      if (identity(stat) !== attempt.file || stat.ctimeNs !== verified.ctimeNs) throw Error();
      fchmodSync(verifiedFile, 0o700);
    } finally {
      closeSync(verifiedFile);
    }
    const chosen = target(image);
    place(image, temp, chosen);
    destination = chosen;
    recorded(store, attempt);
    if (match(image, destination, attempt).nlink !== 1n) throw Error();
    await actions.restart(destination);
  } catch (error) {
    if (attempt) {
      cleanup(image, temp, attempt);
      if (destination) putBack(image, destination, attempt);
      if (store.read().attempt?.file === attempt.file) store.save({ attempt: undefined });
    }
    throw error;
  }
}
