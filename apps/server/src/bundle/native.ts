/** A dependency that is copied into the bundle's `node_modules` as a package, not built into `lib`. */
export interface KeptPackage {
  name: string;
  /** The package that depends on it, which it is found from; the server when absent. */
  dependent?: string;
  reason: string;
  /** Folders of the package, relative to it, that are left out. */
  skip?: readonly string[];
}

/** Every dependency the bundle keeps as a package, copied in this order. */
export const keptPackages: readonly KeptPackage[] = [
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
    name: "@koromix/koffi-linux-x64",
    dependent: "koffi",
    reason: "koffi's Node add-on for Linux x64.",
    skip: ["musl_x64"],
  },
  {
    name: "@transcribe-cpp/linux-x64-cpu-vulkan",
    dependent: "transcribe-cpp",
    reason: "The speech engine's shared libraries for Linux x64.",
  },
  {
    name: "node-pty",
    reason:
      "The terminal host's pseudo-terminals. It loads its prebuilt Node add-on from its prebuilds folder, by a path relative to itself.",
    skip: [
      "prebuilds/darwin-arm64",
      "prebuilds/darwin-x64",
      "prebuilds/linux-arm64",
      "prebuilds/win32-arm64",
      "prebuilds/win32-x64",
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
