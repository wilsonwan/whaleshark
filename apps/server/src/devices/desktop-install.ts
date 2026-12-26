import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import type { DownloadSource } from "../dictation/download-source.ts";
import { Downloader, DownloadError } from "../dictation/downloads.ts";
import { ModelFiles } from "../dictation/model-files.ts";
import type { AddressedFile } from "../dictation/models.ts";
import { untilAborted } from "../forge-run.ts";
import { DeviceRefused } from "./platform.ts";

export const driverVersion = "0.86.0";

export function driverArchive(arch: string): AddressedFile | undefined {
  if (arch !== "x64" && arch !== "arm64") return;
  const file = `cua-driver-rs-${driverVersion}-linux-${arch === "x64" ? "x86_64" : arch}-binary.tar.gz`;
  return {
    file,
    url: `https://github.com/trycua/cua/releases/download/cua-driver-rs-v${driverVersion}/${file}`,
    ...(arch === "x64"
      ? {
          bytes: 31392766,
          sha256: "07b49e93c1b05f9f4d60f50ed25e01f0a8ef93ecffb65f255970075c3277afff",
        }
      : {
          bytes: 29476711,
          sha256: "70e048c6a0a0c5e07e9f9f04b3f004ade752c41d5a428b51b09603c8c6290281",
        }),
  };
}

export type AskInstall = (bytes: number, signal: AbortSignal) => Promise<boolean>;

export class DesktopInstall {
  readonly #folder: ModelFiles;
  readonly #download: Downloader;
  readonly #file: AddressedFile;
  readonly #stop = new AbortController();
  #pending?: Promise<string>;
  #owner?: AbortSignal;

  constructor(
    dataDir: string,
    log: (line: string) => void,
    file = driverArchive(process.arch)!,
    source?: DownloadSource,
  ) {
    this.#file = file;
    const directory = join(dataDir, "cua-driver", driverVersion, process.arch);
    this.#folder = new ModelFiles({ dataDir, directory, files: [file], log });
    this.#download = new Downloader({ folder: this.#folder, log, source });
  }

  get busy() {
    return !!this.#pending;
  }

  async program(ask: AskInstall, signal: AbortSignal): Promise<string> {
    this.#stop.signal.throwIfAborted();
    signal.throwIfAborted();
    if (this.#pending) {
      const owner = this.#owner!;
      try {
        return await untilAborted(this.#pending, signal);
      } catch (error) {
        if (!owner.aborted || signal.aborted) throw error;
        return this.program(ask, signal);
      }
    }
    this.#owner = signal;
    return (this.#pending = this.#install(
      ask,
      AbortSignal.any([signal, this.#stop.signal]),
    ).finally(() => {
      this.#pending = undefined;
      this.#owner = undefined;
    }));
  }

  async #install(ask: AskInstall, signal: AbortSignal) {
    const folder = this.#folder;
    const program = join(folder.directory, "cua-driver");
    if (existsSync(program)) return program;
    const file = this.#file;
    if (!(await ask(file.bytes, signal)))
      throw new DeviceRefused(
        "The person declined the cua-driver installation. Do not ask again unless they request it.",
      );
    signal.throwIfAborted();
    folder.prepare();
    const temp = mkdtempSync(join(folder.directory, "install-"));
    try {
      folder.remove(file);
      await this.#download.download([file], { signal, onProgress: () => {} });
      await promisify(execFile)("tar", ["-xzf", folder.path(file), "-C", temp, "cua-driver"], {
        signal,
        timeout: 30000,
      });
      signal.throwIfAborted();
      const binary = join(temp, "cua-driver");
      chmodSync(binary, 0o700);
      renameSync(binary, program);
      return program;
    } catch (error) {
      if (error instanceof DownloadError && error.code === "checksum_mismatch")
        throw new DeviceRefused(
          "The cua-driver SHA-256 checksum did not match. The download was deleted.",
        );
      throw new DeviceRefused("Could not download or unpack cua-driver.");
    } finally {
      folder.remove(file);
      rmSync(temp, { recursive: true, force: true });
    }
  }

  async close() {
    this.#stop.abort();
    await this.#pending?.catch(() => {});
  }
}
