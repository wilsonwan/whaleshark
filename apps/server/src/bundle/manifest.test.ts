import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { temporaryFolder } from "../test-support.ts";
import {
  hashFile,
  manifestFileName,
  maxBundleFiles,
  maxDatabaseVersion,
  maxManifestBytes,
  maxPathBytes,
  maxVersionBytes,
  parseManifest,
  readManifest,
  verifyBundle,
  type BundleManifest,
} from "./manifest.ts";

let root: string;
let removeRoot: () => Promise<void>;
beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
});
afterEach(async () => {
  await removeRoot();
});

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function manifestOf(files: Record<string, string>): BundleManifest {
  return {
    version: "0.0.1",
    platform: "linux",
    arch: "x64",
    node: "26.15.1",
    protocol: 1,
    entry: "lib/main.js",
    files: Object.entries(files).map(([path, text]) => ({
      path,
      size: Buffer.byteLength(text),
      sha256: sha256(text),
    })),
  };
}

const sample = { node: "#!/bin/sh\n", "lib/main.js": "main\n", "lib/chunk.js": "chunk\n" };

function writeBundle(dir: string, files: Record<string, string>): BundleManifest {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text, { mode: path === "node" ? 0o755 : 0o644 });
  }
  const manifest = manifestOf(files);
  writeFileSync(join(dir, manifestFileName), JSON.stringify(manifest));
  return manifest;
}

function withFiles(paths: string[]): BundleManifest {
  return {
    ...manifestOf({}),
    entry: paths[0] ?? "lib/main.js",
    files: paths.map((path) => ({ path, size: 0, sha256: sha256("") })),
  };
}

describe("parseManifest", () => {
  test("accepts a valid manifest and keeps only its known fields", () => {
    const manifest = manifestOf(sample);
    expect(parseManifest({ ...manifest, later: true })).toEqual(manifest);
  });

  test(`accepts ${maxBundleFiles} files and refuses one more`, () => {
    const paths = Array.from({ length: maxBundleFiles + 1 }, (_, index) => `lib/${index}.js`);
    expect(() => parseManifest(withFiles(paths.slice(0, -1)))).not.toThrow();
    expect(() => parseManifest(withFiles(paths))).toThrow(`more than ${maxBundleFiles} files`);
  });

  test(`accepts a path of ${maxPathBytes} bytes and refuses a longer one`, () => {
    const longest = `lib/${"é".repeat((maxPathBytes - 4) / 2)}`;
    expect(Buffer.byteLength(longest)).toBe(maxPathBytes);
    expect(() => parseManifest(withFiles([longest]))).not.toThrow();
    expect(() => parseManifest(withFiles([`${longest}x`]))).toThrow(
      `longer than ${maxPathBytes} bytes`,
    );
  });

  test.each([
    ["/lib/main.js", "absolute"],
    ["lib/../../main.js", "goes up"],
    ["..", "goes up"],
    ["lib//main.js", "not a plain relative path"],
    ["./lib/main.js", "not a plain relative path"],
    ["lib/", "not a plain relative path"],
  ])("refuses the path %j", (path, reason) => {
    expect(() => parseManifest(withFiles(["lib/main.js", path]))).toThrow(reason);
    expect(() => parseManifest({ ...withFiles([path]), entry: path })).toThrow(reason);
  });

  test("refuses a path listed twice, the manifest itself, and an entry that is not a file", () => {
    expect(() => parseManifest(withFiles(["lib/main.js", "lib/main.js"]))).toThrow("twice");
    expect(() => parseManifest(withFiles(["lib/main.js", manifestFileName]))).toThrow(
      `lists ${manifestFileName}`,
    );
    expect(() => parseManifest({ ...withFiles(["lib/main.js"]), entry: "lib/other.js" })).toThrow(
      "is not a file",
    );
  });

  test(`accepts a version of ${maxVersionBytes} bytes and refuses a longer one`, () => {
    const longest = `0.0.1+${"a".repeat(maxVersionBytes - 6)}`;
    expect(() => parseManifest({ ...manifestOf(sample), version: longest })).not.toThrow();
    expect(() => parseManifest({ ...manifestOf(sample), version: `${longest}a` })).toThrow(
      `longer than ${maxVersionBytes} bytes`,
    );
  });

  test.each(["0.0.1+a/b", "0.0.1+a_b", "0.0.1 ", "../0.0.1", "0.0.1+é"])(
    "refuses the version %j",
    (version) => {
      expect(() => parseManifest({ ...manifestOf(sample), version })).toThrow("is not a version");
    },
  );

  test.each(["x64", "arm64"] as const)("accepts the arch %s", (arch) => {
    expect(parseManifest({ ...manifestOf(sample), arch }).arch).toBe(arch);
  });

  test("accepts a manifest without database and keeps database when it is given", () => {
    expect(parseManifest(manifestOf(sample))).not.toHaveProperty("database");
    expect(parseManifest({ ...manifestOf(sample), database: 7 }).database).toBe(7);
  });

  test(`accepts a database from 1 to ${maxDatabaseVersion} and refuses anything else`, () => {
    const withDatabase = (database: unknown) => () =>
      parseManifest({ ...manifestOf(sample), database });
    expect(withDatabase(1)).not.toThrow();
    expect(withDatabase(maxDatabaseVersion)).not.toThrow();
    for (const database of [0, maxDatabaseVersion + 1, 1.5, "7", null]) {
      expect(withDatabase(database)).toThrow(`from 1 to ${maxDatabaseVersion}`);
    }
  });

  test.each([
    ["platform", "darwin"],
    ["arch", "arm"],
    ["arch", "aarch64"],
    ["arch", "x86_64"],
    ["node", "v26.15.1"],
    ["protocol", 0],
    ["protocol", 1.5],
    ["files", {}],
  ])("refuses %s %j", (key, value) => {
    expect(() => parseManifest({ ...manifestOf(sample), [key]: value })).toThrow();
  });

  test.each([{ size: -1 }, { size: 1.5 }, { sha256: "A".repeat(64) }, { sha256: "a".repeat(63) }])(
    "refuses a file with %j",
    (change) => {
      const manifest = manifestOf(sample);
      const [first, ...rest] = manifest.files;
      expect(() =>
        parseManifest({ ...manifest, files: [{ ...first, ...change }, ...rest] }),
      ).toThrow();
    },
  );
});

describe("readManifest", () => {
  test("reads a bundle's manifest", () => {
    const manifest = writeBundle(root, sample);
    expect(readManifest(root)).toEqual(manifest);
  });

  test(`refuses a manifest over ${maxManifestBytes} bytes, even when it is valid`, () => {
    const text = JSON.stringify(manifestOf(sample));
    writeFileSync(join(root, manifestFileName), text.padEnd(maxManifestBytes, " "));
    expect(readManifest(root).version).toBe("0.0.1");
    writeFileSync(join(root, manifestFileName), text.padEnd(maxManifestBytes + 1, " "));
    expect(() => readManifest(root)).toThrow(`larger than ${maxManifestBytes} bytes`);
  });

  test("does not follow a symbolic link to a manifest", () => {
    const elsewhere = join(root, "elsewhere");
    writeBundle(elsewhere, sample);
    mkdirSync(join(root, "bundle"));
    symlinkSync(join(elsewhere, manifestFileName), join(root, "bundle", manifestFileName));
    expect(() => readManifest(join(root, "bundle"))).toThrow(/Cannot read .*ELOOP/);
  });

  test("names a missing manifest by its cause", () => {
    let caught: unknown;
    try {
      readManifest(root);
    } catch (error) {
      caught = error;
    }
    expect(((caught as Error).cause as NodeJS.ErrnoException).code).toBe("ENOENT");
  });

  test("refuses a manifest that is not a regular file, without waiting on it", () => {
    expect(spawnSync("mkfifo", [join(root, manifestFileName)]).status).toBe(0);
    expect(() => readManifest(root)).toThrow("not a regular file");
  });

  test("refuses text that is not JSON", () => {
    writeFileSync(join(root, manifestFileName), "{");
    expect(() => readManifest(root)).toThrow("not valid JSON");
  });
});

describe("verifyBundle", () => {
  test("accepts a folder that matches its manifest", () => {
    const manifest = writeBundle(root, sample);
    expect(verifyBundle(root, manifest)).toBeUndefined();
  });

  test("names a missing file, a changed size and a changed content", () => {
    const manifest = writeBundle(root, sample);
    writeFileSync(join(root, "lib/chunk.js"), "CHUNK\n");
    expect(verifyBundle(root, manifest)).toBe('"lib/chunk.js" does not match its SHA-256');
    writeFileSync(join(root, "lib/chunk.js"), "chunk!\n");
    expect(verifyBundle(root, manifest)).toBe('"lib/chunk.js" has 7 bytes, not 6');
    writeFileSync(join(root, "lib/chunk.js"), "");
    writeFileSync(join(root, "lib/main.js"), "");
    expect(verifyBundle(root, manifest)).toBe('"lib/main.js" has 0 bytes, not 5');
  });

  test("names a node that is not executable", () => {
    const manifest = writeBundle(root, sample);
    chmodSync(join(root, "node"), 0o644);
    expect(verifyBundle(root, manifest)).toBe('"node" is not executable');
  });

  test("names a launcher that is not executable", () => {
    const manifest = writeBundle(root, { ...sample, whaleshark: "#!/bin/sh\n" });
    expect(verifyBundle(root, manifest)).toBe('"whaleshark" is not executable');
  });

  test("names a file the manifest does not list", () => {
    const manifest = writeBundle(root, sample);
    writeFileSync(join(root, "lib/extra.js"), "");
    expect(verifyBundle(root, manifest)).toBe('"lib/extra.js" is not in the manifest');
  });

  test(`stops listing a folder after ${maxBundleFiles} files`, () => {
    const manifest = writeBundle(root, sample);
    mkdirSync(join(root, "many"));
    for (let index = 0; index <= maxBundleFiles; index++) {
      writeFileSync(join(root, "many", String(index)), "");
    }
    expect(verifyBundle(root, manifest)).toBe(`${root} holds more than ${maxBundleFiles} files`);
  });

  test("refuses a symbolic link in place of a file or a folder", () => {
    const elsewhere = join(root, "elsewhere");
    const manifest = writeBundle(elsewhere, sample);
    const bundle = join(root, "bundle");
    writeBundle(bundle, { node: sample.node });
    symlinkSync(join(elsewhere, "lib"), join(bundle, "lib"));
    expect(verifyBundle(bundle, manifest)).toBe('"lib" is a symbolic link');
  });

  test("refuses a file that is neither a regular file nor a folder", () => {
    const manifest = writeBundle(root, sample);
    expect(spawnSync("mkfifo", [join(root, "pipe")]).status).toBe(0);
    expect(verifyBundle(root, manifest)).toBe('"pipe" is not a regular file');
  });
});

test("hashFile reads no more than the size it is given", () => {
  writeFileSync(join(root, "file"), "abc");
  expect(hashFile(join(root, "file"), 3)).toBe(sha256("abc"));
  expect(hashFile(join(root, "file"), 2)).toBeUndefined();
});
