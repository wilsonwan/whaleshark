import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, basename, resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { draftRelease } from "./draft-release.ts";
import { runCommand, type Runner } from "./release-command.ts";
import { assemble, checkReleaseFolder } from "./release-contents.ts";
import {
  checkFiles,
  collectFiles,
  limits,
  payload,
  signatureName,
  sumsName,
} from "./release-files.ts";
import { downloads } from "./release-manifest.ts";
import { repositoryVersion } from "./release-version.ts";
import { rehearseRelease } from "./release-rehearsal.ts";
import { writeServerRelease } from "./server-release.ts";
import { testSignature } from "./test-release-signature.ts";

let root: string;
let folder: string;
const version = repositoryVersion();
const otherVersion = version === "0.0.1" ? "0.0.2" : "0.0.1";
const apk = `whaleshark-android-${version}.apk`;
const names = [
  `Whaleshark-${version}-x86_64.AppImage`,
  `Whaleshark-Setup-${version}-x64.exe`,
  "server-release.json",
  apk,
  apk + ".sha256",
  ...["arm64", "x64"].map((arch) => `whaleshark-guest-way-${version}-linux-${arch}.gz`),
  ...["arm64", "x64"].map((arch) => `whaleshark-server-${version}-linux-${arch}.tar.gz`),
];
const file = (name: string) => join(folder, name);
const line = (name: string) =>
  createHash("sha256")
    .update(readFileSync(file(name)))
    .digest("hex") +
  "  " +
  name +
  "\n";
const sums = () => names.map(line).join("");
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "release-"));
  folder = join(root, "files");
  mkdirSync(folder);
  for (const name of names) writeFileSync(file(name), name);
  writeServerRelease([folder]);
  writeFileSync(file(apk + ".sha256"), line(apk));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("assembly writes exactly nine sorted lines and the unsigned check is explicit", () => {
  const expected = sums();
  assemble(folder, version);
  expect(readFileSync(file(sumsName), "utf8")).toBe(expected);
  expect(readdirSync(folder).sort()).toEqual([...names, sumsName].sort());
  expect(checkReleaseFolder(folder, true)).toBe(version);
  expect(() => checkReleaseFolder(folder, false, root)).toThrow();
  expect(() => assemble(folder, version)).toThrow();
  writeFileSync(file(signatureName), "invalid");
  expect(() => checkReleaseFolder(folder, true)).toThrow();
  expect(() => checkReleaseFolder(folder, false, root)).toThrow();
});

test.each(names)("reject missing, misnamed, empty, linked and oversized %s", (name) => {
  const path = file(name);
  const saved = join(root, "saved");
  renameSync(path, saved);
  const reject = () => {
    expect(() => assemble(folder, version)).toThrow();
    expect(existsSync(file(sumsName))).toBe(false);
  };
  reject();
  for (const wrong of [name.toUpperCase(), name.replace(version, otherVersion) + ".other"]) {
    writeFileSync(file(wrong), "x");
    reject();
    rmSync(file(wrong));
  }
  for (const make of [
    () => mkdirSync(path),
    () => writeFileSync(path, ""),
    () => symlinkSync(saved, path),
    () => linkSync(saved, path),
  ]) {
    make();
    reject();
    rmSync(path, { recursive: true });
  }
  renameSync(saved, path);
  const size = readFileSync(path).length;
  const key = (
    ["linux", "windows", "list", "android", "sidecar", "way", "way", "server", "server"] as const
  )[names.indexOf(name)];
  expect(() => assemble(folder, version, { ...limits, [key]: size - 1 })).toThrow();
  expect(existsSync(file(sumsName))).toBe(false);
  assemble(folder, version, {
    ...limits,
    [key]:
      key === "server" || key === "way"
        ? Math.max(
            ...names
              .filter((n) => n.startsWith(name.slice(0, 14)))
              .map((n) => readFileSync(file(n)).length),
          )
        : size,
  });
  writeFileSync(path, "changed");
  expect(() => checkFiles(folder, version, "draft")).toThrow();
});

test("the server records and APK sidecar bind both CPUs, exact sizes and digests", () => {
  const reject = () => {
    expect(() => assemble(folder, version)).toThrow();
    expect(existsSync(file(sumsName))).toBe(false);
  };
  for (const name of ["mapping.txt", "test.jks", "a".repeat(129), "extra"]) {
    writeFileSync(file(name), "x");
    reject();
    rmSync(file(name));
  }
  const sidecar = line(apk);
  for (const bad of [
    sidecar.trimEnd(),
    sidecar.replace("  ", " "),
    sidecar.toUpperCase(),
    sidecar + "\n",
    "0".repeat(64) + sidecar.slice(64),
  ]) {
    writeFileSync(file(apk + ".sha256"), bad);
    reject();
  }
  writeFileSync(file(apk + ".sha256"), sidecar);
  const { path, release } = writeServerRelease([folder]);
  const original = readFileSync(path, "utf8");
  writeFileSync(path, original.replaceAll(version, otherVersion));
  reject();
  for (const record of Object.values(release.files)) {
    for (const change of [
      { size: record.size - 1 },
      { sha256: "a".repeat(64) },
      { name: "wrong" },
    ]) {
      const copy = structuredClone(release);
      Object.assign(
        Object.values(copy.files).find((f) => f.name === record.name)!,
        change,
      );
      writeFileSync(path, JSON.stringify(copy));
      reject();
    }
    writeFileSync(path, original);
    writeFileSync(file(record.name), "short");
    reject();
    writeFileSync(file(record.name), record.name.toUpperCase());
    reject();
    writeFileSync(file(record.name), record.name);
  }
  expect(() => assemble(folder, version, { ...limits, sums: sums().length - 1 })).toThrow();
  assemble(folder, version, { ...limits, sums: sums().length });
});

test("a duplicate across artifact folders fails before flattening", () => {
  const incoming = join(root, "incoming");
  for (const { group, name } of payload(version)) {
    mkdirSync(join(incoming, group), { recursive: true });
    renameSync(file(name), join(incoming, group, name));
  }
  rmSync(folder, { recursive: true });
  const duplicate = join(incoming, "linux", apk);
  writeFileSync(duplicate, "duplicate");
  expect(() => collectFiles(incoming, folder, version)).toThrow();
  expect(existsSync(folder)).toBe(false);
  rmSync(duplicate);
  collectFiles(incoming, folder, version);
  assemble(folder, version);
});

test("a valid signature cannot authorize reordered, duplicate, unsafe or incorrect checksums", () => {
  assemble(folder, version);
  const good = sums();
  const lines = good.trimEnd().split("\n");
  mkdirSync(join(root, "apps/desktop"), { recursive: true });
  const key = join(root, "apps/desktop/release-key.pub");
  const check = () => checkReleaseFolder(folder, false, root);
  function sign(text: string) {
    const pair = testSignature(Buffer.from(text));
    writeFileSync(key, pair.keyText);
    writeFileSync(file(sumsName), text);
    writeFileSync(file(signatureName), pair.armour());
  }
  for (const text of [
    good.trimEnd(),
    good + "\n",
    good.replace(names[1], "../unsafe"),
    good.replace(lines[2], lines[1]),
    [...lines].reverse().join("\n") + "\n",
    good.replace("  ", " "),
    good.replace(lines[0].slice(0, 64), "a".repeat(64)),
  ]) {
    sign(text);
    expect(check).toThrow();
  }
  sign(good);
  expect(check()).toBe(version);
  writeFileSync(key, testSignature(Buffer.alloc(0)).keyText);
  expect(check).toThrow(/signing key/);
  sign(good);
  writeFileSync(file(signatureName), "bad");
  expect(check).toThrow(/armour/);
  sign(good);
  writeFileSync(file(apk), "edited");
  expect(check).toThrow();
  rmSync(file(apk));
  expect(check).toThrow();
});

function nightlyFiles() {
  const nightly = `${version}-nightly.20261222.1`;
  const files = join(root, "nightly");
  mkdirSync(files);
  for (const { name } of payload(nightly)) writeFileSync(join(files, name), name);
  writeServerRelease([files]);
  const name = `whaleshark-android-${nightly}.apk`;
  writeFileSync(
    join(files, name + ".sha256"),
    `${createHash("sha256").update(name).digest("hex")}  ${name}\n`,
  );
  assemble(files, nightly);
  return { nightly, files };
}

test("a release passes only with the signature of the key for its version's kind", () => {
  const { nightly, files } = nightlyFiles();
  expect(checkReleaseFolder(files, true, ".", { WHALESHARK_NIGHTLY_VERSION: nightly })).toBe(
    nightly,
  );
  expect(() => checkReleaseFolder(files, true, ".", {})).toThrow();
  assemble(folder, version);
  mkdirSync(join(root, "apps/desktop"), { recursive: true });
  const sign = (target: string, kind: "stable" | "nightly") => {
    const pair = testSignature(readFileSync(join(target, sumsName)), kind);
    const name = kind === "stable" ? "release-key.pub" : "nightly-key.pub";
    writeFileSync(join(root, "apps/desktop", name), pair.keyText);
    writeFileSync(join(target, signatureName), pair.armour());
  };
  const check = (target: string) => checkReleaseFolder(target, false, root);
  sign(folder, "nightly");
  sign(files, "stable");
  expect(() => check(folder)).toThrow("Unexpected signing key.");
  expect(() => check(files)).toThrow("Unexpected signing key.");
  sign(folder, "stable");
  sign(files, "nightly");
  expect(check(folder)).toBe(version);
  expect(check(files)).toBe(nightly);
});

test("the rehearsal drafts a stable release and publishes a nightly to a stand-in", () => {
  const { nightly, files } = nightlyFiles();
  assemble(folder, version);
  const lines: string[] = [];
  const log = (text: string) => lines.push(text);
  rehearseRelease(files, nightly, log);
  expect(lines.at(-1)).toBe(`Checked Whaleshark ${nightly}, signed by a throwaway key.`);
  expect(lines).toContain(`Test only Published Whaleshark ${nightly}.`);
  expect(
    lines.every((text, index) => index === lines.length - 1 || text.startsWith("Test only")),
  ).toBe(true);
  lines.length = 0;
  rehearseRelease(folder, version, log);
  expect(lines.filter((text) => text.startsWith("Test only gh"))).toHaveLength(2);
  expect(existsSync(join(files, signatureName))).toBe(false);
  writeFileSync(join(files, "server-release.json"), "{}");
  expect(() => rehearseRelease(files, nightly, log)).toThrow();
});

test("the rehearsal shows why its throwaway key could not be made", () => {
  const { nightly, files } = nightlyFiles();
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "ssh-keygen"), "#!/bin/sh\necho no space left >&2\nexit 1\n", {
    mode: 0o755,
  });
  vi.stubEnv("PATH", bin);
  try {
    expect(() => rehearseRelease(files, nightly, () => {})).toThrow(
      "no space left\n\nCould not make a throwaway nightly key.",
    );
  } finally {
    vi.unstubAllEnvs();
  }
});

const success = { status: 0, stdout: Buffer.from("[]"), stderr: Buffer.alloc(0) };
test("only eight rechecked paths reach the verified draft command", () => {
  assemble(folder, version);
  const calls: string[][] = [];
  const run: Runner = (cmd, args, options) => {
    expect(cmd).toBe("gh");
    calls.push(args);
    expect(options.timeout).toBe(args[1] === "list" ? 60000 : 480000);
    expect(options.maxBuffer).toBe(1048576);
    if (args[1] === "create") {
      const notes = readFileSync(args[8], "utf8");
      expect(notes.startsWith(downloads(version))).toBe(true);
      for (const text of [
        version,
        "--unsigned-draft",
        "ssh-keygen -Y sign",
        "SHA256SUMS.sig",
        "sha256sum --check",
      ])
        expect(notes).toContain(text);
    }
    return success;
  };
  draftRelease(folder, version, run);
  expect(calls).toEqual([
    ["release", "list", "--limit", "1001", "--json", "tagName,isDraft"],
    [
      "release",
      "create",
      "v" + version,
      "--draft",
      "--verify-tag",
      "--title",
      "Whaleshark " + version,
      "--notes-file",
      expect.any(String),
      ...[...names, sumsName].map(file),
    ],
  ]);
  expect(existsSync(calls[1][8])).toBe(false);
  writeFileSync(file(names[0]), "edited");
  expect(() => draftRelease(folder, version, run)).toThrow();
  expect(calls).toHaveLength(2);
});

test("failed, incomplete or matched lookups stop before creation and partial uploads never retry", () => {
  assemble(folder, version);
  const history = (count: number) =>
    JSON.stringify(
      Array.from({ length: count }, (_, i) => ({ tagName: "other" + i, isDraft: false })),
    );
  for (const result of [
    ...[
      "{",
      "{}",
      "[{}]",
      '[{"tagName":"test","isDraft":0}]',
      history(1001),
      ...[true, false].map((isDraft) => JSON.stringify([{ tagName: "v" + version, isDraft }])),
    ].map((text) => ({ ...success, stdout: Buffer.from(text) })),
    { ...success, status: 1 },
    { ...success, error: new Error("sensitive") },
    { ...success, status: null },
    { ...success, stderr: Buffer.alloc(1048575) },
  ]) {
    const calls: string[] = [];
    expect(() =>
      draftRelease(folder, version, (_, args) => {
        calls.push(args[1]);
        return result;
      }),
    ).toThrow();
    expect(calls).toEqual(["list"]);
  }
  const calls: string[] = [];
  expect(() =>
    draftRelease(folder, version, (_, args) => {
      calls.push(args[1]);
      return args[1] === "list"
        ? { ...success, stdout: Buffer.from(history(1000)) }
        : { ...success, status: 1 };
    }),
  ).toThrow(/partial/);
  expect(calls).toEqual(["list", "create"]);
  expect(runCommand("gh", [], 60000, () => ({ ...success, stderr: Buffer.alloc(1048574) }))).toBe(
    "[]",
  );
  expect(() =>
    runCommand("git", [], 30000, () => {
      throw Error("sensitive");
    }),
  ).toThrow("Could not run git.");
});

test("only a stable release is drafted for the owner's signature", () => {
  expect(() =>
    draftRelease(folder, "0.0.1-nightly.20261222.1", () => {
      throw new Error("Unexpected command");
    }),
  ).toThrow("Only a stable release");
});

test("the write job imports only built-ins and its local dependency closure", () => {
  const seen = new Set<string>();
  function inspect(name: string) {
    if (seen.has(name)) return;
    seen.add(name);
    const source = readFileSync(join("scripts", name), "utf8");
    expect(source).not.toMatch(/\brequire\s*\(|\bimport\s*\(/);
    for (const [, spec] of source.matchAll(/(?:from|import)\s*["']([^"']+)["']/g)) {
      if (spec.startsWith("node:")) continue;
      expect(spec).toBe("./" + basename(spec));
      inspect(basename(spec));
    }
  }
  inspect("release-draft.ts");
  expect([...seen].sort()).toEqual([
    "draft-release.ts",
    "release-command.ts",
    "release-draft.ts",
    "release-files.ts",
    "release-manifest.ts",
  ]);
});

function command(script: string, args: string[], cwd = root) {
  return spawnSync(process.execPath, [resolve("scripts", script + ".ts"), ...args], {
    cwd,
    env: { HOME: root, TMPDIR: root, PATH: root },
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 65536,
  });
}

async function commandAsync(script: string, args: readonly string[]) {
  const child = spawn(process.execPath, [resolve("scripts", script + ".ts"), ...args], {
    cwd: root,
    env: { HOME: root, TMPDIR: root, PATH: root },
  });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => (stderr += text));
  const [status] = (await once(child, "close")) as [number | null];
  return { status, stderr };
}

test("release:check requires an explicit unsigned switch for the draft", () => {
  assemble(folder, version);
  const check = (...args: string[]) => command("release-check", args, process.cwd());
  expect(check(folder).status).toBe(1);
  const result = check("--unsigned-draft", folder);
  expect(result.status).toBe(0);
  expect(result.stdout).toContain(`Whaleshark ${version} (unsigned draft)`);
  writeFileSync(file(signatureName), "invalid");
  expect(check("--unsigned-draft", folder).status).toBe(1);
});

test("each release script refuses missing and extra arguments", async () => {
  const cases = [
    ["release-check", ["--unsigned-draft", "files"], "Usage: pnpm release:check"],
    ["set-version", ["1.2.3"], "Usage: pnpm version:set"],
    ["release-collect", ["incoming", "files", version], "Expected source, folder and version."],
    ...[
      "release-assemble",
      "release-draft",
      "release-rehearse",
      "sign-nightly",
      "publish-nightly",
    ].map((name) => [name, ["files", version], "Expected folder and version."] as const),
  ] as const;
  const runs = cases.flatMap(([script, args, message]) =>
    [args.slice(0, -1), [...args, "extra"]].map(async (input) => ({
      script,
      input,
      message,
      ...(await commandAsync(script, input)),
    })),
  );
  for (const { script, input, message, status, stderr } of await Promise.all(runs)) {
    expect({ script, input, status }).toEqual({ script, input, status: 1 });
    expect(stderr, script).toContain(message);
  }
});
