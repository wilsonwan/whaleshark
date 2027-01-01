import { checkBundleVersion } from "@whaleshark/server-release";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readBounded } from "./bounded-file";

const manifest = "bundle.json";
const maxManifestBytes = 4 * 1024 * 1024;
const maxFiles = 20_000;
const maxPathBytes = 512;
const device = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;
const damaged =
  "The Windows server bundle is missing or damaged. Reinstall Whaleshark and try again.";
const unusable =
  "Cannot use the Windows server program folder. Check free space and write access to Whaleshark in Local AppData.";
const conflict =
  "The installed Windows server files differ. Move that version’s folder out of Whaleshark\\server in Local AppData and try again.";

export class BundleProblem extends Error {}

const files = {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
  readBounded,
};

type Files = typeof files;

function valid(condition: unknown): asserts condition {
  if (!condition) throw new BundleProblem(damaged);
}

function safePart(part: string) {
  return !!part && !/[. ]$|[<>:"\\|?*\p{Cc}]/u.test(part) && !device.test(part);
}

function parse(text: string, version: string) {
  const data = JSON.parse(text) as Record<string, unknown>;
  valid(data.platform === "win32" && data.arch === "x64");
  valid(checkBundleVersion(data.version, "Server version") === version && safePart(version));
  valid(Array.isArray(data.files) && data.files.length <= maxFiles);
  const listed = new Map<string, { size: number; sha256: string }>();
  const folders = new Set<string>();
  const names = new Set([manifest.toUpperCase()]);
  for (const item of data.files as Record<string, unknown>[]) {
    const { path, size, sha256 } = item;
    valid(typeof path === "string" && Buffer.byteLength(path) <= maxPathBytes);
    valid(typeof size === "number" && Number.isSafeInteger(size) && size >= 0);
    valid(typeof sha256 === "string" && /^[0-9a-f]{64}$/.test(sha256));
    let name = "";
    for (const part of path.split("/")) {
      valid(safePart(part));
      name = name ? name + "/" + part : part;
      if (name !== path && folders.has(name)) continue;
      const key = name.toUpperCase();
      valid(!names.has(key));
      names.add(key);
      if (name !== path) folders.add(name);
    }
    listed.set(path, { size, sha256 });
  }
  valid(listed.has("node.exe") && typeof data.entry === "string" && listed.has(data.entry));
  valid(data.entry !== "node.exe");
  return { entry: data.entry, listed, folders, text };
}

async function directory(path: string, fs: Files) {
  if (
    !(await fs.lstat(path)).isDirectory() ||
    (await fs.realpath(path)).toLowerCase() !== resolve(path).toLowerCase()
  )
    throw new BundleProblem(unusable);
}

async function readManifest(folder: string, fs: Files) {
  await directory(folder, fs);
  const path = join(folder, manifest);
  const stat = await fs.lstat(path);
  valid(stat.isFile() && stat.nlink === 1);
  return fs.readBounded(path, maxManifestBytes);
}

async function verify(folder: string, bundle: ReturnType<typeof parse>, fs: Files) {
  valid((await readManifest(folder, fs)) === bundle.text);
  let found = 0;
  const buffer = Buffer.alloc(1024 * 1024);
  async function visit(parent: string) {
    for (const name of await fs.readdir(join(folder, parent))) {
      const relative = parent ? parent + "/" + name : name;
      if (relative === manifest) continue;
      const path = join(folder, relative);
      const stat = await fs.lstat(path);
      if (stat.isDirectory()) {
        valid(bundle.folders.has(relative));
        await visit(relative);
        continue;
      }
      const expected = bundle.listed.get(relative);
      valid(expected && stat.isFile() && stat.nlink === 1 && stat.size === expected.size);
      const hash = createHash("sha256");
      const handle = await fs.open(path, "r");
      try {
        let total = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buffer);
          if (!bytesRead) break;
          total += bytesRead;
          valid(total <= expected.size);
          hash.update(buffer.subarray(0, bytesRead));
        }
        valid(total === expected.size && hash.digest("hex") === expected.sha256);
      } finally {
        await handle.close();
      }
      found++;
    }
  }
  await visit("");
  valid(found === bundle.listed.size);
}

async function exists(path: string, fs: Files) {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function installWindowsBundle(
  source: string,
  local: string | undefined,
  version: string,
  fs = files,
) {
  let bundle: ReturnType<typeof parse>;
  try {
    bundle = parse(await readManifest(source, fs), version);
    await verify(source, bundle, fs);
  } catch {
    throw new BundleProblem(damaged);
  }
  try {
    if (!local || !isAbsolute(local)) throw new BundleProblem(unusable);
    await directory(local, fs);
    const app = join(local, "Whaleshark");
    const root = join(app, "server");
    for (const folder of [app, root]) {
      await fs.mkdir(folder, { recursive: true });
      await directory(folder, fs);
    }
    const target = join(root, version);
    const program = { node: join(target, "node.exe"), entry: join(target, bundle.entry) };
    if (!(await exists(target, fs))) {
      const temp = await fs.mkdtemp(join(root, ".install-"));
      let published = false;
      try {
        for (const relative of bundle.listed.keys()) {
          const path = join(temp, relative);
          await fs.mkdir(dirname(path), { recursive: true });
          await fs.copyFile(join(source, relative), path, constants.COPYFILE_EXCL);
        }
        await fs.writeFile(join(temp, manifest), bundle.text, { flag: "wx" });
        await verify(temp, bundle, fs);
        if (!(await exists(target, fs))) {
          await fs.rename(temp, target);
          published = true;
          return program;
        }
      } catch (error) {
        if (!(await exists(target, fs))) throw error;
      } finally {
        if (!published) await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
      }
    }
    try {
      await verify(target, bundle, fs);
    } catch {
      throw new BundleProblem(conflict);
    }
    return program;
  } catch (error) {
    throw error instanceof BundleProblem ? error : new BundleProblem(unusable);
  }
}
