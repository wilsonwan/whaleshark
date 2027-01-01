import { execFile, spawn, type ChildProcess } from "node:child_process";
import { closeSync, fstatSync, openSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { promisify } from "node:util";
import { checkBundleVersion, type BundleArch } from "../apps/server/src/bundle/manifest.ts";
import { maxReleaseFileBytes, serverReleaseFileName } from "../apps/server/src/bundle/release.ts";
import { quote } from "../apps/server/src/log.ts";

const run = promisify(execFile);
const packTimeoutMs = 10 * 60_000;
const maxShownError = 1000;

/** The time of the checkout's last commit, in seconds since 1970. Throws when git cannot tell. */
export async function commitTime(checkout: string): Promise<number> {
  const printed = await run("git", ["log", "-1", "--format=%ct"], {
    cwd: checkout,
    timeout: 30_000,
    maxBuffer: 1024,
  }).then(
    ({ stdout }) => stdout.trim(),
    (cause: unknown) => {
      throw new Error(
        "The build needs the time of the checkout's last commit, and git cannot tell",
        { cause },
      );
    },
  );
  const time = Number(printed);
  if (!/^[0-9]+$/.test(printed) || !Number.isSafeInteger(time)) {
    throw new Error("The build needs the time of the checkout's last commit, and git cannot tell");
  }
  return time;
}

export interface PackOptions {
  bundleDir: string;
  version: string;
  arch: BundleArch;
  /** The file's name, when it is not the one of a Linux release file. It ends in `.tar.gz`. */
  name?: string;
  /** Every entry's modification time, in seconds since 1970. */
  mtime: number;
  maxBytes?: number;
}

/**
 * Resolves once `child` ends with 0. Rejects with an Error that names `what`, the code or signal
 * and the end of what it wrote to a piped standard error.
 */
export function processEnded(child: ChildProcess, what: string): Promise<void> {
  let errors = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    errors = (errors + chunk).slice(-maxShownError);
  });
  return new Promise((resolve, reject) => {
    child.once("error", (error) => reject(new Error(`${what} could not run: ${error.message}`)));
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else
        reject(
          new Error(`${what} ended with ${code ?? signal}: ${quote(errors.trim(), maxShownError)}`),
        );
    });
  });
}

/**
 * Packs the bundle folder as `<parent>/whaleshark-server-<version>-linux-<arch>.tar.gz` with the
 * system GNU `tar` and `gzip`, and returns its path. The bundle is one top folder named like the
 * file without `.tar.gz`; names are sorted, owners are 0 and every time is `mtime`, and the gzip
 * header holds no name or time, so one folder always packs to the same bytes. The file is written
 * as `.partial` beside and renamed into place only when it is at most `maxBytes`; the partial file
 * is removed whatever happens.
 */
export async function packRelease(options: PackOptions): Promise<string> {
  const version = checkBundleVersion(options.version, "The bundle's version");
  const maxBytes = options.maxBytes ?? maxReleaseFileBytes;
  const name = options.name ?? serverReleaseFileName(version, options.arch);
  if (!/^[A-Za-z0-9._+-]+\.tar\.gz$/.test(name)) throw new Error(`${name} is not a release file`);
  const out = join(dirname(options.bundleDir), name);
  const partial = `${out}.partial`;
  rmSync(partial, { force: true });
  const fd = openSync(partial, "wx", 0o644);
  try {
    const tar = spawn(
      "tar",
      [
        "--create",
        "--format=gnu",
        "--sort=name",
        "--owner=0",
        "--group=0",
        "--numeric-owner",
        `--mtime=@${options.mtime}`,
        "--mode=u=rwX,go=rX",
        `--transform=s,^[^/]*,${name.slice(0, -".tar.gz".length)},`,
        "--directory",
        dirname(options.bundleDir),
        "--",
        basename(options.bundleDir),
      ],
      {
        env: { ...process.env, LC_ALL: "C" },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: packTimeoutMs,
      },
    );
    const gzip = spawn("gzip", ["-n"], {
      stdio: ["pipe", fd, "pipe"],
      timeout: packTimeoutMs,
    });
    gzip.stdin?.on("error", () => {});
    tar.stdout?.pipe(gzip.stdin as NodeJS.WritableStream);
    const results = await Promise.allSettled([
      processEnded(tar, "tar"),
      processEnded(gzip, "gzip"),
    ]);
    for (const result of results) if (result.status === "rejected") throw result.reason;
    const size = fstatSync(fd).size;
    if (size > maxBytes) {
      throw new Error(`The release file has ${size} bytes, over the limit of ${maxBytes}`);
    }
    renameSync(partial, out);
    return out;
  } finally {
    closeSync(fd);
    rmSync(partial, { force: true });
  }
}
