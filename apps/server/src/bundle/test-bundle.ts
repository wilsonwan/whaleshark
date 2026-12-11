import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ServiceContext } from "../service.ts";
import type { BundleFile, BundleManifest } from "./manifest.ts";
import type { RunningBundle } from "./install.ts";

/**
 * A fake `systemctl` and `loginctl`. Each records its environment's XDG_RUNTIME_DIR and its
 * arguments, and answers from a file named after the program and its subcommand: the first line
 * is the exit code and the rest is printed. With no such file it prints nothing and exits with 0.
 */
const fakeProgram = `#!/bin/sh
name=$(basename "$0")
printf '%s|%s\\n' "\${XDG_RUNTIME_DIR-unset}" "$name $*" >> "$FAKE_DIR/calls"
sub=
for arg in "$@"; do case "$arg" in -*) ;; *) sub=$arg; break ;; esac; done
answer="$FAKE_DIR/answers/$name-$sub"
if [ -f "$answer" ]; then
  tail -n +2 "$answer"
  exit "$(head -n 1 "$answer")"
fi
exit 0
`;

export const uid = process.getuid?.() ?? 1000;

export interface FakeService {
  context: ServiceContext;
  fakeDir: string;
  out: string[];
  err: string[];
  /** Sets what the fake `program` prints and exits with for `subcommand`. */
  answer(program: string, subcommand: string, code: number, output?: string): void;
  /** The calls made so far, as "program arguments", and then forgotten. */
  takeCalls(): string[];
  /** The XDG_RUNTIME_DIR that each call saw. */
  runtimeDirs(): string[];
}

/** A service context in the folder `root` whose home, XDG folders and service manager are fake. */
export function setUpFakeService(root: string): FakeService {
  const fakeDir = join(root, "fake");
  mkdirSync(join(fakeDir, "bin"), { recursive: true });
  mkdirSync(join(fakeDir, "answers"));
  for (const name of ["systemctl", "loginctl"]) {
    writeFileSync(join(fakeDir, "bin", name), fakeProgram, { mode: 0o755 });
  }
  const runtimeBase = join(root, "run-user");
  mkdirSync(join(runtimeBase, String(uid)), { recursive: true, mode: 0o700 });
  const out: string[] = [];
  const err: string[] = [];
  const service: FakeService = {
    fakeDir,
    out,
    err,
    context: {
      env: {
        PATH: `${join(fakeDir, "bin")}:${process.env.PATH}`,
        FAKE_DIR: fakeDir,
        XDG_RUNTIME_DIR: `/run/user/${uid}`,
        XDG_CONFIG_HOME: join(root, "config"),
        XDG_DATA_HOME: join(root, "share"),
      },
      uid,
      username: "tester",
      home: join(root, "home"),
      runtimeBase,
      nodePath: "/opt/node/bin/node",
      entryPath: "/checkout/apps/server/src/main.ts",
      out: (line) => out.push(line),
      err: (line) => err.push(line),
    },
    answer(program, subcommand, code, output = "") {
      writeFileSync(join(fakeDir, "answers", `${program}-${subcommand}`), `${code}\n${output}`);
    },
    takeCalls() {
      const path = join(fakeDir, "calls");
      if (!existsSync(path)) return [];
      const calls = readFileSync(path, "utf8").trim().split("\n");
      writeFileSync(path, "");
      return calls.filter(Boolean).map((call) => call.slice(call.indexOf("|") + 1));
    },
    runtimeDirs() {
      return readFileSync(join(fakeDir, "calls"), "utf8")
        .trim()
        .split("\n")
        .map((call) => call.slice(0, call.indexOf("|")));
    },
  };
  service.answer("loginctl", "show-user", 0, "no");
  return service;
}

export interface TestBundleOptions {
  /** The manifest's version. */
  version?: string;
  /** Files to add or replace, by path. */
  files?: Record<string, string>;
}

/**
 * Writes a small bundle into `dir`: a stand-in `node`, `lib/main.js`, a package, a file of a
 * kept dependency and `bundle.json` with the real sizes and SHA-256 of them. The files are
 * written with modes that an install must not keep.
 */
export function makeBundle(dir: string, options: TestBundleOptions = {}): RunningBundle {
  const version = options.version ?? "0.0.1";
  const contents: Record<string, string> = {
    node: "#!/bin/sh\nexit 0\n",
    "lib/main.js": `export const version = ${JSON.stringify(version)};\n`,
    "package.json": JSON.stringify({ name: "whaleshark-server", version }),
    "node_modules/dependency/index.js": "export const value = 1;\n",
    ...options.files,
  };
  const files: BundleFile[] = [];
  for (const [path, text] of Object.entries(contents).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const target = join(dir, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text, { mode: path === "node" ? 0o700 : 0o600 });
    files.push({
      path,
      size: Buffer.byteLength(text),
      sha256: createHash("sha256").update(text).digest("hex"),
    });
  }
  const manifest: BundleManifest = {
    version,
    platform: "linux",
    arch: "x64",
    node: "26.15.0",
    protocol: 1,
    entry: "lib/main.js",
    files,
  };
  writeFileSync(join(dir, "bundle.json"), JSON.stringify(manifest, null, 2), { mode: 0o600 });
  return { dir, manifest };
}
