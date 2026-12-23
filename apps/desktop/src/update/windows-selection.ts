import { lstatSync, readdirSync, realpathSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  maxReleaseListBytes,
  parseServerRelease,
  releaseListFileName,
} from "@whaleshark/server-release";
import { readBounded } from "../bounded-file";
import { newer, release } from "./feed";
import { identity } from "./installation";
import { checkInventory, removePartial, removePayload, verifyInventorySync } from "./inventory";
import { atomicWrite, type UpdateStore, type WindowsAttempt } from "./store";

export function inside(root: string, ...parts: string[]) {
  const path = join(root, ...parts);
  if (path.length > 32767) throw Error();
  return path;
}

export function directory(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || realpathSync.native(path).toLowerCase() !== path.toLowerCase())
    throw Error();
  return identity(stat);
}

export function regular(path: string) {
  const stat = lstatSync(path, { bigint: true });
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    realpathSync.native(path).toLowerCase() !== path.toLowerCase()
  )
    throw Error();
  return stat;
}

const exists = (path: string) => !!lstatSync(path, { throwIfNoEntry: false });
const executable = "Whaleshark.exe";

interface Selection {
  active: string;
  previous?: string;
}

export class WindowsInstall {
  readonly root: string;
  readonly key: string;
  readonly version: string;
  readonly token?: string;
  readonly initial: string;
  readonly id: string;
  readonly entry: string;
  readonly selection: string;
  readonly running: string;
  readonly original: string;

  constructor(root: string, key: string, version: string, running: string, token?: string) {
    this.root = root;
    this.key = key;
    this.version = version;
    this.token = token;
    for (let path = root; dirname(path) !== path; path = dirname(path)) directory(path);
    this.id = directory(root);
    this.entry = inside(root, executable);
    if (exists(inside(root, "server"))) throw Error();
    regular(this.entry);
    regular(inside(root, "Uninstall Whaleshark.exe"));
    const list = inside(root, "resources", releaseListFileName);
    regular(list);
    this.initial = parseServerRelease(readBounded(list, maxReleaseListBytes)).version;
    if (!release(this.initial) || !release(version)) throw Error();
    checkInventory(root, this.initial, key, true);
    this.selection = inside(root, "active.json");
    this.running =
      version === this.initial ? this.entry : inside(this.payload(version), executable);
    if (this.running.toLowerCase() !== running.toLowerCase()) throw Error();
    this.original = identity(regular(this.running));
    this.read();
  }

  container(version: string) {
    if (!newer(version, this.initial)) throw Error();
    return inside(this.root, "update-" + version);
  }

  payload(version: string) {
    return inside(this.container(version), version);
  }

  read(): Selection {
    if (directory(this.root) !== this.id || identity(regular(this.running)) !== this.original)
      throw Error();
    if (!exists(this.selection)) return { active: this.initial };
    regular(this.selection);
    const text = readBounded(this.selection, 1024);
    const { active, previous } = JSON.parse(text) as Selection;
    if (
      !previous ||
      !newer(active, previous) ||
      (previous !== this.initial && !newer(previous, this.initial)) ||
      JSON.stringify({ active, previous }) !== text
    )
      throw Error();
    return { active, previous };
  }

  private receipt(version: string) {
    const parent = this.container(version);
    const id = directory(parent);
    const path = inside(parent, "verified");
    regular(path);
    const digest = readBounded(path, 1024);
    if (!digest.startsWith(id + "\n") || !/^[a-f0-9]{64}$/.test(digest.slice(id.length + 1)))
      throw Error();
    return digest.slice(id.length + 1);
  }

  target() {
    const { active } = this.read();
    if (this.version !== this.initial || active === this.initial) return;
    const digest = this.receipt(active);
    if (
      verifyInventorySync(this.payload(active), active, this.key) !== digest ||
      this.read().active !== active
    )
      throw Error();
    return inside(this.payload(active), executable);
  }

  selected() {
    if (this.read().active !== this.version) throw Error();
  }

  current() {
    this.selected();
    if (this.version === this.initial) verifyInventorySync(this.root, this.version, this.key, true);
    else if (
      this.receipt(this.version) !==
      verifyInventorySync(this.payload(this.version), this.version, this.key)
    )
      throw Error();
  }

  private retire(version: string) {
    if (version === this.initial || version === this.version) return;
    const digest = this.receipt(version);
    removePayload(this.payload(version), digest);
    const parent = this.container(version);
    unlinkSync(inside(parent, "verified"));
    rmdirSync(parent);
  }

  /** Removes what an update could not remove of the versions before the last two. */
  private tidy() {
    const { active, previous } = this.read();
    for (const name of readdirSync(this.root)) {
      const version = name.startsWith("update-") ? name.slice("update-".length) : "";
      if (!release(version) || version === previous || !newer(active, version)) continue;
      try {
        this.retire(version);
      } catch {
        continue;
      }
    }
  }

  private discard(attempt: WindowsAttempt) {
    const { version, token, folder, installer, inventory } = attempt;
    const { active } = this.read();
    if (attempt.root !== this.id || !newer(version, active) || this.version !== active) return;
    const stage = inside(this.root, ".stage-" + token);
    if (!folder) return;
    const destination = this.container(version);
    if (!exists(stage) && inventory && exists(destination) && directory(destination) === folder) {
      renameSync(destination, stage);
    }
    if (!exists(stage) || directory(stage) !== folder) return;
    const path = inside(stage, "stage.exe");
    if (exists(path)) {
      if (identity(regular(path)) !== installer) return;
      unlinkSync(path);
    }
    const payload = inside(stage, version);
    if (exists(payload)) removePartial(payload, version, inventory);
    const receipt = inside(stage, "verified");
    if (inventory && exists(receipt)) {
      regular(receipt);
      if (readBounded(receipt, 1024) === folder + "\n" + inventory) unlinkSync(receipt);
    }
    rmdirSync(stage);
  }

  abandon(store: UpdateStore, attempt: WindowsAttempt) {
    try {
      this.discard(attempt);
    } catch {
      if (attempt.inventory && exists(this.container(attempt.version))) return;
    }
    if (store.read().windows?.token === attempt.token) store.save({ windows: undefined });
  }

  recover(store: UpdateStore, ready: () => boolean) {
    const { windows } = store.read();
    const { active, previous } = this.read();
    if (this.version === active) {
      this.current();
      this.tidy();
      if (!windows) return "normal";
      if (windows.root !== this.id) {
        store.save({ windows: undefined });
        return "interrupted";
      }
      this.abandon(store, windows);
      return windows.version === active ? "installed" : "interrupted";
    }
    if (
      !windows?.inventory ||
      !this.token ||
      windows.token !== this.token ||
      windows.version !== this.version ||
      windows.root !== this.id ||
      windows.source !== active ||
      !newer(this.version, active) ||
      directory(this.container(this.version)) !== windows.folder ||
      this.receipt(this.version) !== windows.inventory ||
      verifyInventorySync(this.payload(this.version), this.version, this.key) !==
        windows.inventory ||
      this.read().active !== active ||
      store.read().windows?.token !== this.token ||
      !ready()
    )
      throw Error();
    atomicWrite(this.selection, JSON.stringify({ active: this.version, previous: active }));
    try {
      store.save({ windows: undefined, installed: this.version });
      if (previous) this.retire(previous);
    } catch {
      return "installed";
    }
    return "installed";
  }
}
