import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "vite-plus";
import {
  hashFile,
  listTree,
  manifestFileName,
  maxManifestBytes,
  parseManifest,
  type BundleManifest,
} from "../apps/server/src/bundle/manifest.ts";
import { keptPackages, type KeptPackage } from "../apps/server/src/bundle/native.ts";
import { buildIdPattern, parseVersion } from "../apps/server/src/bundle/version.ts";
import { protocolMajor } from "../packages/protocol/src/index.ts";
import { bundleProblem, maxBundleBytes } from "./bundle-problems.ts";
import { ensureArchive, extractNode, type NodeDownload } from "./node-runtime.ts";

export const checkoutRoot = fileURLToPath(new URL("..", import.meta.url));
export const platformKey = "linux-x64";
export const bundleDirName = platformKey;
export const defaultBundleDir = join(
  checkoutRoot,
  "apps",
  "server",
  "dist",
  "bundle",
  bundleDirName,
);

const executableMode = 0o755;
const folderMode = 0o755;
const fileMode = 0o644;
const entryFile = "lib/main.js";
const builtPrograms = { main: "src/main.ts", "engine-program": "src/dictation/engine-program.ts" };
const fakeBackendStub = `export function createFakeBackend() {
  throw new Error("The fake speech backend is not part of the server bundle");
}
`;
const stubId = "\0whaleshark-fake-backend-stub";

/** The version of the bundle: the server's version, then `+<buildId>` when there is one. */
export function bundleVersion(packageVersion: string, buildId: string | undefined): string {
  if (buildId !== undefined && !buildIdPattern.test(buildId)) {
    throw new Error("The build id is 1 to 40 characters of 0-9, A-Z, a-z, . and -");
  }
  const version = buildId === undefined ? packageVersion : `${packageVersion}+${buildId}`;
  if (parseVersion(version) === undefined) throw new Error(`${version} is not a version`);
  return version;
}

/** Replaces the fake speech engine backend, which only tests use, with a module that throws. */
export function withoutFakeBackend(serverSrc: string): Plugin {
  const fake = join(serverSrc, "dictation", "fake-backend.ts");
  return {
    name: "without-fake-backend",
    enforce: "pre",
    async resolveId(source, importer, options) {
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      return resolved?.id === fake ? stubId : undefined;
    },
    load(id) {
      return id === stubId ? fakeBackendStub : undefined;
    },
  };
}

function isTestFile(name: string): boolean {
  return (
    /\.test\.[cm]?[tj]sx?$/.test(name) ||
    /(?:^|-)test-/.test(name) ||
    name.startsWith("fake-") ||
    /-stand-in/.test(name)
  );
}

/** The modules of the given ids that are tests, test helpers, fakes or stand-ins under one of the folders. */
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

/** What the build emitted that the checks look at. */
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

/** Builds the server's programs and the code they share into `outDir`, all beside each other. */
export async function buildLib(checkout: string, outDir: string): Promise<void> {
  const root = realpathSync(checkout);
  const serverDir = join(root, "apps", "server");
  const serverSrc = join(serverDir, "src");
  const result = await build({
    configFile: false,
    root: serverDir,
    logLevel: "warn",
    publicDir: false,
    plugins: [withoutFakeBackend(serverSrc)],
    ssr: { noExternal: true, external: keptPackages.map((entry) => entry.name) },
    build: {
      ssr: true,
      outDir,
      emptyOutDir: true,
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
}

function findPackage(from: string, name: string): string {
  const paths = createRequire(join(from, "package.json")).resolve.paths(name) ?? [];
  for (const folder of paths) {
    const candidate = join(folder, name);
    if (existsSync(join(candidate, "package.json"))) return realpathSync(candidate);
  }
  throw new Error(`Cannot find the package ${name} from ${from}`);
}

function copyPackage(source: string, destination: string, skip: readonly string[]): void {
  const copy = (relative: string) => {
    mkdirSync(join(destination, relative), { recursive: true });
    for (const entry of readdirSync(join(source, relative), { withFileTypes: true })) {
      const path = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && !skip.includes(path)) copy(path);
      } else if (entry.isFile()) {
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
 * not followed, nested `node_modules` folders and each package's `skip` folders are left out.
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
  node: string;
  protocol: number;
  entry: string;
}

/** Lists the files of the bundle folder with their sizes and hashes and writes `bundle.json`. */
export function writeManifest(dir: string, fields: ManifestFields): BundleManifest {
  const tree = listTree(dir);
  tree.delete(manifestFileName);
  const files = [...tree.keys()].sort().map((path) => {
    const size = tree.get(path) ?? 0;
    const sha256 = hashFile(join(dir, path), size);
    if (sha256 === undefined) throw new Error(`${path} changed while it was hashed`);
    return { path, size, sha256 };
  });
  const manifest = parseManifest({ ...fields, platform: "linux", arch: "x64", files });
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  if (Buffer.byteLength(text) > maxManifestBytes) throw new Error("The manifest is too large");
  writeFileSync(join(dir, manifestFileName), text, { flag: "wx" });
  return manifest;
}

/** Removes `final`, which may be a link that is removed without following it, and puts `partial` there. */
export function replaceFolder(partial: string, final: string): void {
  rmSync(final, { recursive: true, force: true });
  renameSync(partial, final);
}

export interface BuildOptions {
  checkout: string;
  /** The folder the bundle ends up in, such as `apps/server/dist/bundle/linux-x64`. */
  outDir: string;
  buildId?: string;
  node: NodeDownload & { version: string };
  cacheDir: string;
  maxBytes?: number;
  log?: (line: string) => void;
}

export interface BuildResult {
  dir: string;
  version: string;
  manifest: BundleManifest;
}

/**
 * Builds the bundle in a temporary folder beside `outDir`, and replaces `outDir` with it only
 * when every check passed. The temporary folder is removed whatever happens.
 */
export async function buildServerBundle(options: BuildOptions): Promise<BuildResult> {
  const log = options.log ?? (() => {});
  const serverDir = join(options.checkout, "apps", "server");
  const packageVersion = (
    JSON.parse(readFileSync(join(serverDir, "package.json"), "utf8")) as { version: string }
  ).version;
  const version = bundleVersion(packageVersion, options.buildId);
  const parent = dirname(options.outDir);
  mkdirSync(parent, { recursive: true });
  const partial = mkdtempSync(join(parent, `.${basename(options.outDir)}.partial-`));
  try {
    log(`Pinned Node ${options.node.version}`);
    const archive = await ensureArchive({ ...options.node, cacheDir: options.cacheDir });
    const extracted = mkdtempSync(join(tmpdir(), "wsb-node-"));
    try {
      const files = await extractNode(archive, options.node.version, platformKey, extracted);
      copyFileSync(files.node, join(partial, "node"));
      chmodSync(join(partial, "node"), executableMode);
      copyFileSync(files.license, join(partial, "NODE-LICENSE"));
      chmodSync(join(partial, "NODE-LICENSE"), fileMode);
    } finally {
      rmSync(extracted, { recursive: true, force: true });
    }
    log("Building the server");
    await buildLib(options.checkout, join(partial, "lib"));
    log("Copying the native packages");
    copyKeptPackages(keptPackages, join(realpathSync(options.checkout), "apps", "server"), partial);
    writeFileSync(
      join(partial, "package.json"),
      `${JSON.stringify({ name: "whaleshark-server", version, type: "module", private: true }, null, 2)}\n`,
    );
    const manifest = writeManifest(partial, {
      version,
      node: options.node.version,
      protocol: protocolMajor,
      entry: entryFile,
    });
    const problem = bundleProblem(partial, options.maxBytes ?? maxBundleBytes);
    if (problem !== undefined) throw new Error(problem);
    chmodSync(partial, folderMode);
    replaceFolder(partial, options.outDir);
    return { dir: options.outDir, version, manifest };
  } finally {
    rmSync(partial, { recursive: true, force: true });
  }
}
