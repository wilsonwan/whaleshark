import type { BundleArch } from "./manifest.ts";

/** A dependency that is copied into the bundle's `node_modules` as a package, not built into `lib`. */
export interface KeptPackage {
  name: string;
  /** The package that depends on it, which it is found from; the server when absent. */
  dependent?: string;
  reason: string;
  /** Folders and files of the package, relative to it, that are left out. */
  skip?: readonly string[];
}

const unloadedFolders: ReadonlySet<string> = new Set([
  "doc",
  "docs",
  "vendor",
  "include",
  "third_party",
]);
const unloadedFile =
  /(?:\.(?:[cm]?ts|map|h|hh|hpp|c|cc|cpp|inc|s|asm|def|gyp|gypi|md|markdown)|^CMakeLists\.txt)$/i;
const notice = /^(?:licen[cs]e|notice|copying)/i;

/**
 * Whether the server never loads the file at `path`, relative to its package: documentation,
 * headers and sources of native code, vendored source trees, build files, type declarations,
 * TypeScript sources and source maps. Licences and notices are kept, except in those folders.
 * Node does not strip types from files under `node_modules`, so no TypeScript file there is ever
 * loaded.
 */
export function isUnloaded(path: string): boolean {
  const parts = path.split("/");
  const name = parts.at(-1) ?? "";
  if (parts.slice(0, -1).some((folder) => unloadedFolders.has(folder))) return true;
  return !notice.test(name) && unloadedFile.test(name);
}

const nodePtyPrebuilds = [
  "darwin-arm64",
  "darwin-x64",
  "linux-arm64",
  "linux-x64",
  "win32-arm64",
  "win32-x64",
];

/** Every dependency the bundle for `arch` keeps as a package, copied in this order. */
export function keptPackages(arch: BundleArch): readonly KeptPackage[] {
  return [
    {
      name: "transcribe-cpp",
      reason:
        "The speech engine's binding. It finds the engine's shared libraries through its platform package, from where it is installed.",
    },
    {
      name: "koffi",
      dependent: "transcribe-cpp",
      reason:
        "The foreign function library that transcribe-cpp loads the engine with. It loads its Node add-on from its platform package, by a path relative to itself.",
    },
    {
      name: `@koromix/koffi-linux-${arch}`,
      dependent: "koffi",
      reason: `koffi's Node add-on for Linux ${arch}. Its musl build is left out.`,
      skip: [`musl_${arch}`],
    },
    {
      name: `@transcribe-cpp/linux-${arch}-cpu-vulkan`,
      dependent: "transcribe-cpp",
      reason: `The speech engine's shared libraries for Linux ${arch}.`,
    },
    {
      name: "onnxruntime-node",
      reason:
        "The read-aloud voice's binding. It loads its prebuilt Node add-on from its bin folder, by a path relative to itself. The other platforms' builds are left out, and so is the runtime library, which the voice downloads.",
      skip: [
        `bin/napi-v6/linux/${arch}/libonnxruntime.so.1`,
        "bin/napi-v6/darwin",
        "bin/napi-v6/win32",
        `bin/napi-v6/linux/${arch === "x64" ? "arm64" : "x64"}`,
        "script",
      ],
    },
    {
      name: "onnxruntime-common",
      dependent: "onnxruntime-node",
      reason: "The interface of onnxruntime-node, which it loads as a package.",
    },
    {
      name: "node-pty",
      reason:
        "The terminal host's pseudo-terminals. It loads its prebuilt Node add-on from its prebuilds folder, by a path relative to itself. The other platforms' prebuilds are left out.",
      skip: [
        ...nodePtyPrebuilds
          .filter((name) => name !== `linux-${arch}`)
          .map((name) => `prebuilds/${name}`),
        "third_party",
        "src",
        "scripts",
      ],
    },
    {
      name: "@xterm/headless",
      reason:
        "The terminal host's headless terminal. Its `module` field names a file the package does not ship, so Node loads it from its `main`.",
    },
    {
      name: "@xterm/addon-serialize",
      reason:
        "The terminal host's snapshots. Its `module` build has no default export, so Node loads it from its `main`, as the host imports it.",
      skip: ["src"],
    },
  ];
}
