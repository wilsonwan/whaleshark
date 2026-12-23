import { join } from "node:path";
import { readBoundedBytes } from "../bounded-file";
import { isRecord } from "../record";
import { atomicWrite } from "../update/store";
import { version } from "./probe";

/** The version that the server of this computer does not take by itself: it failed, or was undone. */
export class LeftVersion {
  #path: string;
  #left?: string;

  constructor(folder: string) {
    this.#path = join(folder, "server-update.json");
    try {
      const value: unknown = JSON.parse(readBoundedBytes(this.#path, 4096).toString());
      if (isRecord(value) && version(value.left)) this.#left = value.left;
    } catch {
      this.#left = undefined;
    }
  }

  is(version: string) {
    return this.#left === version;
  }

  /** Lasts until the app closes when the file cannot be written. */
  leave(version: string) {
    this.#left = version;
    try {
      atomicWrite(this.#path, JSON.stringify({ left: version }));
    } catch {
      return;
    }
  }
}
