import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { build, normalizePath, type Plugin } from "vite-plus";
import {
  hashFile,
  launcherFileName,
  listTree,
  manifestFileName,
  maxManifestBytes,
  parseManifest,
  type BundleArch,
  type BundleManifest,
} from "../apps/server/src/bundle/manifest.ts";
import { videoProgramFile } from "../apps/server/src/devices/video-program.ts";
import { isUnloaded, keptPackages, type KeptPackage } from "../apps/server/src/bundle/native.ts";
import { serverPlatforms, type ServerPlatform } from "../apps/server/src/bundle/release.ts";
import { buildIdPattern, parseVersion } from "../apps/server/src/bundle/version.ts";
import { latestVersion, migrations } from "../apps/server/src/migrations.ts";
import { readPrices } from "../apps/server/src/usage/prices.ts";
import { buildProgram } from "../apps/server/src/guests/files.ts";
import { protocolMajor } from "../packages/protocol/src/index.ts";
import {
  bundleProblem,
  guestFolderName,
  libraryFileName,
  maxBundleBytes,
  noticesFileName,
} from "./bundle-problems.ts";
import { wayListName, wayListSchema } from "../apps/server/src/guests/way/source.ts";
import { wayFileName } from "./guest-way-build.ts";
import { findPackage } from "./installed-package.ts";
import { noticesText, ownLicence, serverEntries } from "./licences/server.ts";
import {
  ensureArchive,
  extractLibrary,
  extractNode,
  extractPatchelf,
  findLibrariesBeside,
  type LibraryDownload,
  type NodeDownload,
} from "./node-runtime.ts";
import { buildVersion, nightlyVariable } from "./release-version.ts";
import { commitTime, packRelease } from "./server-tarball.ts";

export const checkoutRoot = fileURLToPath(new URL("..", import.meta.url));

export interface BundlePlatform {
  arch: BundleArch;
  /** The ELF `e_machine` of the platform's programs. */
  elfMachine: number;
  cpuName: string;
  /**
   * Words that name another CPU in a folder's name, which is split into words at every character
   * but a-z and 0-9, so `x86_64` is the words `x86` and `64`.
   */
  otherCpuWords: readonly string[];
}

const sharedOtherCpuWords = [
  "ia32",
  "i386",
  "i686",
  "arm",
  "armv7",
  "armv7l",
  "riscv64",
  "ppc64",
  "ppc64le",
  "s390x",
  "mips",
  "mipsel",
  "loong64",
];

export const bundlePlatforms: Readonly<Record<ServerPlatform, BundlePlatform>> = {
  "linux-x64": {
    arch: "x64",
    elfMachine: 0x3e,
    cpuName: "x86-64",
    otherCpuWords: [...sharedOtherCpuWords, "arm64", "aarch64"],
  },
  "linux-arm64": {
    arch: "arm64",
    elfMachine: 0xb7,
    cpuName: "AArch64",
    otherCpuWords: [...sharedOtherCpuWords, "x64", "x86", "amd64"],
  },
};

/** The platform of a machine whose Node reports `arch`. Throws for a CPU the server is not built for. */
export function machinePlatform(arch: string = process.arch): ServerPlatform {
  const platform = serverPlatforms.find((candidate) => candidate === `linux-${arch}`);
  if (platform === undefined) {
    throw new Error(`The server is built for x64 and arm64, and this machine is ${arch}`);
  }
  return platform;
}

export function bundleDir(platform: ServerPlatform): string {
  return join(checkoutRoot, "apps", "server", "dist", "bundle", platform);
}

export interface BundleArgs {
  platform: ServerPlatform;
  buildId: string | undefined;
  /** The folder with the packed programs that let guests in from outside. */
  way: string | undefined;
}

/** Reads the build's command line, or returns a message for people when it is wrong. */
export function parseBundleArgs(
  args: readonly string[],
  arch: string = process.arch,
): BundleArgs | string {
  let values: { platform?: string; build?: string; way?: string };
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        platform: { type: "string" },
        build: { type: "string" },
        way: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    return (error as Error).message;
  }
  let machine: ServerPlatform;
  try {
    machine = machinePlatform(arch);
  } catch (error) {
    return (error as Error).message;
  }
  const platform = values.platform ?? machine;
  if (!serverPlatforms.some((candidate) => candidate === platform)) {
    return `The platform is ${serverPlatforms.join(" or ")}`;
  }
  if (platform !== machine) {
    return `This machine builds only ${machine}: the native packages and the bundle check must run on the CPU they are for`;
  }
  if (values.build !== undefined && !buildIdPattern.test(values.build)) {
    return "The build id is 1 to 40 characters of 0-9, A-Z, a-z, . and -";
  }
  return { platform: machine, buildId: values.build, way: values.way };
}

const run = promisify(execFile);
const stripTimeoutMs = 2 * 60_000;

/**
 * Removes the symbol table and debug sections of the ELF program at `path` in place. It keeps the
 * dynamic symbols, which native add-ons link against, and the build id, which names the unstripped
 * program in Node's release archive.
 */
export async function stripProgram(path: string): Promise<void> {
  await run("strip", ["--strip-all", path], { timeout: stripTimeoutMs });
}

const launcherText = `#!/bin/sh
self=$(readlink -f -- "$0") || exit 4
dir=\${self%/*}
exec "$dir/node" --disable-sigusr1 "$dir/lib/main.js" "$@"
`;
const executableMode = 0o755;
const folderMode = 0o755;
const fileMode = 0o644;
const entryFile = "lib/main.js";
const builtPrograms = {
  main: "src/main.ts",
  "engine-program": "src/dictation/engine-program.ts",
  "voice-program": "src/read-aloud/voice-program.ts",
  "pi-extension": "src/pi-extension.ts",
  "host-main": "src/terminals/host-main.ts",
  "desktop-program": "src/devices/desktop-program.ts",
  "search-program": "src/search/search-program.ts",
  "claude-cli-program": "src/claude-cli-program.ts",
};
const fakeStubs: Readonly<Record<string, string>> = {
  "dictation/fake-backend.ts": `export function createFakeBackend() {
  throw new Error("The fake speech backend is not part of the server bundle");
}
`,
  "read-aloud/fake-voice.ts": `export function fakeVoice() {
  throw new Error("The fake voice is not part of the server bundle");
}
`,
};
const stubPrefix = "\0whaleshark-stub:";

/** The version of a bundle: a nightly version from `env`, or the package's with the build id after `+`. */
export function bundleVersion(
  packageVersion: string,
  buildId: string | undefined,
  env: NodeJS.ProcessEnv = {},
): string {
  if (buildId !== undefined && !buildIdPattern.test(buildId)) {
    throw new Error("The build id is 1 to 40 characters of 0-9, A-Z, a-z, . and -");
  }
  if (buildId !== undefined && env[nightlyVariable])
    throw new Error("A nightly version cannot be used with --build");
  const built = buildVersion(packageVersion, env);
  const version = buildId === undefined ? built : `${built}+${buildId}`;
  if (parseVersion(version) === undefined) throw new Error(`${version} is not a version`);
  return version;
}

/** Replaces the fake speech backend and the fake voice, which only tests use, with modules that throw. */
export function withoutFakeBackend(serverSrc: string): Plugin {
  const stubs = new Map(
    Object.entries(fakeStubs).map(
      ([path, code]) => [normalizePath(join(serverSrc, path)), code] as const,
    ),
  );
  return {
    name: "without-fake-backend",
    enforce: "pre",
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved && stubs.has(resolved.id) ? stubPrefix + resolved.id : undefined;
    },
    load(id) {
      return id.startsWith(stubPrefix) ? stubs.get(id.slice(stubPrefix.length)) : undefined;
    },
  };
}

// ssh2 falls back to Node when its optional native modules for the build machine are absent.
const portableSsh: Plugin = {
  name: "portable-ssh",
  enforce: "pre",
  resolveId(source, importer) {
    if (!importer || !normalizePath(importer).includes("/ssh2/lib/protocol/")) return;
    if (source === "cpu-features" || source === "./crypto/build/Release/sshcrypto.node")
      return "\0whaleshark-ssh-optional";
  },
  load(id) {
    if (id === "\0whaleshark-ssh-optional") return "module.exports = undefined;";
  },
};

function isTestFile(name: string): boolean {
  return (
    /\.test\.[cm]?[tj]sx?$/.test(name) ||
    /(?:^|-)test-/.test(name) ||
    name.startsWith("fake-") ||
    /-stand-in/.test(name)
  );
}

export function testModules(moduleIds: Iterable<string>, folders: readonly string[]): string[] {
  const found = new Set<string>();
  for (const id of moduleIds) {
    const path = id.split("?")[0] ?? id;
    if (
      folders.some((folder) => path.startsWith(`${folder}${sep}`)) &&
      isTestFile(basename(path))
    ) {
      found.add(path);
    }
  }
  return [...found].sort();
}

export interface BuiltFile {
  fileName: string;
  type: "chunk" | "asset";
  isEntry?: boolean;
  moduleIds?: readonly string[];
}

/**
 * The first reason built files are not what `lib` holds: a file in a folder, a missing program, or
 * a module that only tests use.
 */
export function libProblem(
  output: readonly BuiltFile[],
  folders: readonly string[],
): string | undefined {
  for (const file of output) {
    if (file.fileName.includes("/")) return `${file.fileName} is built into a folder of lib`;
  }
  for (const name of Object.keys(builtPrograms)) {
    if (!output.some((file) => file.fileName === `${name}.js` && file.isEntry)) {
      return `lib/${name}.js is not built`;
    }
  }
  const tests = testModules(
    output.flatMap((file) => file.moduleIds ?? []),
    folders,
  );
  if (tests.length > 0) return `The build holds modules only tests use: ${tests.join(", ")}`;
  return undefined;
}

/**
 * Builds the server's programs and the code they share into `outDir` itself, with no subfolders,
 * which `programBeside` relies on. Without `outDir` it writes nothing. Returns the ids of the
 * modules in the programs.
 */
export async function buildLib(
  checkout: string,
  outDir: string | undefined,
  arch: BundleArch,
): Promise<string[]> {
  const root = realpathSync(checkout);
  const serverDir = join(root, "apps", "server");
  const serverSrc = join(serverDir, "src");
  const result = await build({
    configFile: false,
    define: {
      WHALESHARK_PRICES: JSON.stringify(readPrices(join(serverSrc, "usage", "prices.json"))),
    },
    root: serverDir,
    logLevel: "warn",
    publicDir: false,
    plugins: [portableSsh, withoutFakeBackend(serverSrc)],
    ssr: { noExternal: true, external: keptPackages(arch).map((entry) => entry.name) },
    build: {
      ssr: true,
      ...(outDir === undefined ? { write: false } : { outDir, emptyOutDir: true }),
      minify: false,
      rolldownOptions: {
        input: builtPrograms,
        output: { format: "esm", entryFileNames: "[name].js", chunkFileNames: "[name]-[hash].js" },
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const files = outputs.flatMap((entry) =>
    "output" in entry ? entry.output : [],
  ) as readonly BuiltFile[];
  const problem = libProblem(files, [serverSrc, join(root, "packages")]);
  if (problem !== undefined) throw new Error(problem);
  return files.flatMap((file) => file.moduleIds ?? []);
}

/** The program for guests is not part of `lib`, so that it holds no code of the server. */
export function writeGuestProgram(source: string, into: string): void {
  mkdirSync(into, { mode: folderMode });
  for (const [name, text] of buildProgram(source))
    writeFileSync(join(into, name), text, { mode: fileMode });
}

/** Names the program that lets guests in from outside, which the server fetches when it is asked to. */
export function writeWayList(
  way: string,
  version: string,
  platform: ServerPlatform,
  into: string,
): void {
  const name = wayFileName(version, platform);
  const packed = readFileSync(join(way, name));
  const contents = (bytes: Uint8Array) => ({
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  const list = wayListSchema.parse({
    version,
    name,
    ...contents(packed),
    program: contents(gunzipSync(packed)),
  });
  writeFileSync(join(into, wayListName), `${JSON.stringify(list, null, 2)}\n`, { mode: fileMode });
}

function copyPackage(source: string, destination: string, skip: readonly string[]): void {
  const copy = (relative: string) => {
    for (const entry of readdirSync(join(source, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (skip.includes(path)) continue;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") copy(path);
      } else if (entry.isFile()) {
        if (isUnloaded(path)) continue;
        mkdirSync(dirname(join(destination, path)), { recursive: true });
        copyFileSync(join(source, path), join(destination, path));
        chmodSync(join(destination, path), fileMode);
      } else {
        throw new Error(`${join(source, path)} is not a regular file, and a bundle holds no links`);
      }
    }
  };
  copy("");
}

/**
 * Copies each package into `<into>/node_modules/<name>`. A package is found from the real folder
 * of the package that depends on it, or from `serverDir`, the way Node would find it. Links are
 * not followed. Nested `node_modules` folders, each package's `skip` paths and every file the
 * server never loads are left out.
 */
export function copyKeptPackages(
  packages: readonly KeptPackage[],
  serverDir: string,
  into: string,
): void {
  const found = new Map<string, string>();
  for (const entry of packages) {
    const from = entry.dependent === undefined ? serverDir : found.get(entry.dependent);
    if (from === undefined)
      throw new Error(`${entry.name} comes after its dependent ${entry.dependent}`);
    const folder = findPackage(from, entry.name);
    found.set(entry.name, folder);
    copyPackage(folder, join(into, "node_modules", entry.name), entry.skip ?? []);
  }
}

export interface ManifestFields {
  version: string;
  arch: BundleArch;
  node: string;
  protocol: number;
  entry: string;
}

export function writeManifest(dir: string, fields: ManifestFields): BundleManifest {
  const tree = listTree(dir);
  tree.delete(manifestFileName);
  const files = [...tree.keys()].sort().map((path) => {
    const size = tree.get(path) ?? 0;
    const sha256 = hashFile(join(dir, path), size);
    if (sha256 === undefined) throw new Error(`${path} changed while it was hashed`);
    return { path, size, sha256 };
  });
  const manifest = parseManifest({
    ...fields,
    platform: "linux",
    database: latestVersion(migrations),
    files,
  });
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  if (Buffer.byteLength(text) > maxManifestBytes) throw new Error("The manifest is too large");
  writeFileSync(join(dir, manifestFileName), text, { flag: "wx" });
  return manifest;
}

/** Removes `final` without following it when it is a link, and renames `partial` to it. */
export function replaceFolder(partial: string, final: string): void {
  rmSync(final, { recursive: true, force: true });
  renameSync(partial, final);
}

export interface BuildOptions {
  checkout: string;
  outDir: string;
  platform: ServerPlatform;
  buildId?: string;
  /** The folder with the packed programs that let guests in from outside. A release has them. */
  way?: string;
  /** The environment that may name a nightly version. */
  env?: NodeJS.ProcessEnv;
  node: NodeDownload & { version: string };
  library: LibraryDownload;
  patchelf: NodeDownload;
  videoProgram: NodeDownload;
  cacheDir: string;
  maxBytes?: number;
  log?: (line: string) => void;
  strip?: (path: string) => Promise<void>;
  pack?: typeof packRelease;
}

export interface BuildResult {
  dir: string;
  version: string;
  manifest: BundleManifest;
  tarball: string;
}

/**
 * Builds the bundle in a temporary folder beside `outDir`, and replaces `outDir` with it only
 * when every check passed, then packs it as the release file beside it. The temporary folder is
 * removed whatever happens.
 */
export async function buildServerBundle(options: BuildOptions): Promise<BuildResult> {
  const log = options.log ?? (() => {});
  const serverDir = join(options.checkout, "apps", "server");
  const packageVersion = (
    JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8")) as { version: string }
  ).version;
  const version = bundleVersion(packageVersion, options.buildId, options.env);
  const platform = bundlePlatforms[options.platform];
  const mtime = await commitTime(options.checkout);
  const parent = dirname(options.outDir);
  mkdirSync(parent, { recursive: true });
  const partial = mkdtempSync(join(parent, `.${basename(options.outDir)}.partial-`));
  try {
    log(`Pinned Node ${options.node.version}`);
    const { cacheDir } = options;
    const archive = await ensureArchive({ ...options.node, cacheDir });
    const libraryPackage = await ensureArchive({ ...options.library, cacheDir });
    const patchelfArchive = await ensureArchive({ ...options.patchelf, cacheDir });
    const videoProgram = await ensureArchive({ ...options.videoProgram, cacheDir });
    copyFileSync(videoProgram, join(partial, videoProgramFile));
    chmodSync(join(partial, videoProgramFile), fileMode);
    const extracted = mkdtempSync(join(tmpdir(), "wsb-node-"));
    try {
      const files = await extractNode(archive, options.node.version, options.platform, extracted);
      copyFileSync(files.node, join(partial, "node"));
      chmodSync(join(partial, "node"), executableMode);
      log("Stripping Node");
      await (options.strip ?? stripProgram)(join(partial, "node"));
      const library = await extractLibrary(libraryPackage, options.library.file, extracted);
      copyFileSync(library, join(partial, libraryFileName));
      chmodSync(join(partial, libraryFileName), fileMode);
      const patchelf = await extractPatchelf(patchelfArchive, extracted);
      await findLibrariesBeside(join(partial, "node"), patchelf);
      copyFileSync(files.license, join(partial, "NODE-LICENSE"));
      chmodSync(join(partial, "NODE-LICENSE"), fileMode);
    } finally {
      rmSync(extracted, { recursive: true, force: true });
    }
    log("Building the server");
    const modules = await buildLib(options.checkout, join(partial, "lib"), platform.arch);
    const entries = serverEntries(options.checkout, modules, [platform.arch]);
    writeFileSync(
      join(partial, noticesFileName),
      noticesText(ownLicence(options.checkout), entries),
      { mode: fileMode },
    );
    writeGuestProgram(
      join(options.checkout, "apps", "server", "src", "guests"),
      join(partial, guestFolderName),
    );
    if (options.way !== undefined) writeWayList(options.way, version, options.platform, partial);
    log("Copying the native packages");
    copyKeptPackages(
      keptPackages(platform.arch),
      join(realpathSync(options.checkout), "apps", "server"),
      partial,
    );
    writeFileSync(
      join(partial, "package.json"),
      `${JSON.stringify({ name: "whaleshark-server", version, type: "module", private: true }, null, 2)}\n`,
    );
    writeFileSync(join(partial, launcherFileName), launcherText);
    chmodSync(join(partial, launcherFileName), executableMode);
    const manifest = writeManifest(partial, {
      version,
      arch: platform.arch,
      node: options.node.version,
      protocol: protocolMajor,
      entry: entryFile,
    });
    const problem = bundleProblem(partial, platform, options.maxBytes ?? maxBundleBytes);
    if (problem !== undefined) throw new Error(problem);
    chmodSync(partial, folderMode);
    replaceFolder(partial, options.outDir);
    log("Packing the release file");
    const tarball = await (options.pack ?? packRelease)({
      bundleDir: options.outDir,
      version,
      arch: platform.arch,
      mtime,
    });
    return { dir: options.outDir, version, manifest, tarball };
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
}
