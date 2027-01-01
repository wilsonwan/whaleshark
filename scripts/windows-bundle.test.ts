import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vite-plus/test";
import { listTree } from "../apps/server/src/bundle/manifest.ts";
import { checkoutRoot } from "./server-bundle.ts";
import { peFile, zipFile } from "./test-pe.ts";
import {
  ensurePackage,
  extractWindowsNode,
  lockedPackage,
  needsVisualCpp,
  peImports,
  peProblem,
  unpackPackage,
  visualCppName,
  visualCppNotice,
  windowsFilesProblem,
  windowsLauncherText,
  windowsReleaseFileName,
  windowsRequiredFiles,
  zipMembers,
} from "./windows-bundle.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ws-wb-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(base: string, files: Record<string, string | Buffer>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(base, path)), { recursive: true });
    writeFileSync(join(base, path), content);
  }
}

describe("the launcher", () => {
  test("starts the Node beside it with the server's program, passes every argument on and ends with Node's exit code", () => {
    expect(windowsLauncherText.split("\r\n")).toEqual([
      "@echo off",
      '"%~dp0node.exe" --disable-sigusr1 "%~dp0lib\\main.js" %*',
      "exit /b %ERRORLEVEL%",
      "",
    ]);
  });

  test("the release file is named for Windows x64", () => {
    expect(windowsReleaseFileName("1.2.3")).toBe("whaleshark-server-1.2.3-win32-x64.tar.gz");
  });
});

describe("a zip archive", () => {
  test.each([[true], [false]])("gives the named members, stored %j", (stored) => {
    const archive = zipFile({ "a/one.txt": "one", "a/two.txt": "two".repeat(500) }, { stored });
    const members = zipMembers(archive, ["a/two.txt"]);
    expect([...members.keys()]).toEqual(["a/two.txt"]);
    expect(members.get("a/two.txt")?.toString()).toBe("two".repeat(500));
  });

  test("a missing member, a file that is no zip and another way of packing are refused", () => {
    const archive = zipFile({ "a/one.txt": "one" });
    expect(() => zipMembers(archive, ["a/two.txt"])).toThrow("The zip file holds no a/two.txt");
    expect(() => zipMembers(Buffer.from("x".repeat(100)), ["a"])).toThrow("is not a zip file");
    expect(() => zipMembers(zipFile({ a: "one" }, { method: 12 }), ["a"])).toThrow(
      "packed in a way that is not supported",
    );
  });

  test("a member that does not match its checksum is refused", () => {
    const archive = zipFile({ a: "one" }, { stored: true });
    archive[30 + 1] = 0x58;
    expect(() => zipMembers(archive, ["a"])).toThrow(
      "a in the zip file does not match its checksum",
    );
  });

  test("only node.exe and LICENSE are written from Node's archive", () => {
    const program = peFile();
    const archive = join(root, "node.zip");
    writeFileSync(
      archive,
      zipFile({
        "node-v1.2.3-win-x64/node.exe": program,
        "node-v1.2.3-win-x64/npm.cmd": "npm",
        "node-v1.2.3-win-x64/LICENSE": "The licence",
      }),
    );
    const into = join(root, "out");
    mkdirSync(into);
    const files = extractWindowsNode(archive, "1.2.3", into);
    expect(readdirSync(into).sort()).toEqual(["LICENSE", "node.exe"]);
    expect(readFileSync(files.node).equals(program)).toBe(true);
    expect(readFileSync(files.license, "utf8")).toBe("The licence");
    expect(() => extractWindowsNode(archive, "1.2.4", join(root, "out"))).toThrow(
      "The zip file holds no node-v1.2.4-win-x64/node.exe",
    );
  });
});

describe("a package the build machine has not installed", () => {
  const lockfile = [
    "packages:",
    "",
    "  '@scope/thing-win32-x64@1.0.0':",
    `    resolution: {integrity: sha512-${"A".repeat(86)}==}`,
    "    cpu: [x64]",
    "",
    "  plain@2.0.0:",
    "    resolution: {integrity: sha512-short}",
    "",
  ].join("\n");

  test("is the one the lockfile pins, and nothing else", () => {
    expect(lockedPackage(lockfile, "@scope/thing-win32-x64", "1.0.0")).toEqual({
      name: "@scope/thing-win32-x64",
      version: "1.0.0",
      sha512: `${"A".repeat(86)}==`,
    });
    expect(() => lockedPackage(lockfile, "@scope/thing-win32-x64", "1.0.1")).toThrow(
      "pnpm-lock.yaml does not pin @scope/thing-win32-x64 1.0.1",
    );
    expect(() => lockedPackage(lockfile, "plain", "2.0.0")).toThrow("does not pin plain 2.0.0");
  });

  test("the Windows packages of the speech engine and of koffi are pinned by this checkout", () => {
    const real = readFileSync(join(checkoutRoot, "pnpm-lock.yaml"), "utf8");
    for (const [name, dependent] of [
      ["@koromix/koffi-win32-x64", "koffi"],
      ["@transcribe-cpp/win32-x64-cpu-vulkan", "transcribe-cpp"],
    ] as const) {
      const folder = join(checkoutRoot, "apps/server/node_modules", dependent, "package.json");
      const wanted = (
        JSON.parse(readFileSync(folder, "utf8")) as { optionalDependencies: Record<string, string> }
      ).optionalDependencies[name];
      expect(lockedPackage(real, name, wanted ?? "").sha512).toHaveLength(88);
    }
  });

  function packed(): { bytes: Buffer; sha512: string } {
    put(join(root, "pack", "package"), { "package.json": "{}", "thing.dll": peFile() });
    const file = join(root, "thing.tgz");
    execFileSync("tar", ["-czf", file, "-C", join(root, "pack"), "package"]);
    const bytes = readFileSync(file);
    return { bytes, sha512: createHash("sha512").update(bytes).digest("base64") };
  }

  test("is downloaded once from the registry, kept when it matches the lockfile, and unpacked", async () => {
    const { bytes, sha512 } = packed();
    const asked: string[] = [];
    const download = ((url: string) => {
      asked.push(url);
      return Promise.resolve(new Response(new Uint8Array(bytes)));
    }) as typeof fetch;
    const locked = { name: "@scope/thing-win32-x64", version: "1.0.0", sha512 };
    const cache = join(root, "cache");
    const file = await ensurePackage(locked, cache, download);
    expect(await ensurePackage(locked, cache, download)).toBe(file);
    expect(asked).toEqual([
      "https://registry.npmjs.org/@scope/thing-win32-x64/-/thing-win32-x64-1.0.0.tgz",
    ]);
    expect(readdirSync(cache)).toEqual(["@scope+thing-win32-x64-1.0.0.tgz"]);
    const folder = await unpackPackage(file, join(root, "unpacked"));
    expect(readdirSync(folder).sort()).toEqual(["package.json", "thing.dll"]);
  });

  test("another file than the lockfile's is refused and not kept, also when it was cached", async () => {
    const { bytes, sha512 } = packed();
    const locked = { name: "thing", version: "1.0.0", sha512 };
    const cache = join(root, "cache");
    const other = (() => Promise.resolve(new Response("other"))) as typeof fetch;
    await expect(ensurePackage(locked, cache, other)).rejects.toThrow(
      "not the one in pnpm-lock.yaml",
    );
    expect(readdirSync(cache)).toEqual([]);
    writeFileSync(join(cache, "thing-1.0.0.tgz"), "damaged");
    const never = (() => Promise.reject(new Error("asked"))) as typeof fetch;
    await expect(ensurePackage(locked, cache, never)).rejects.toThrow(
      "not the one in pnpm-lock.yaml",
    );
    expect(existsSync(join(cache, "thing-1.0.0.tgz"))).toBe(false);
    writeFileSync(join(cache, "thing-1.0.0.tgz"), bytes);
    expect(await ensurePackage(locked, cache, never)).toBe(join(cache, "thing-1.0.0.tgz"));
  });

  test("a name that is not a package's is refused before any request", async () => {
    const never = (() => Promise.reject(new Error("asked"))) as typeof fetch;
    await expect(
      ensurePackage({ name: "../thing", version: "1.0.0", sha512: "" }, root, never),
    ).rejects.toThrow("is not a package of the registry");
  });
});

describe("the programs of a Windows bundle", () => {
  test("a whole program for x64 has no problem", () => {
    const file = peFile();
    expect(peProblem(file, file.length)).toBeUndefined();
  });

  test.each([
    [Buffer.from("#!/bin/sh\n".repeat(20)), "is not a Windows program"],
    [peFile({ machine: 0xaa64 }), "is a Windows program for machine 0xaa64, not x64"],
    [peFile({ machine: 0x14c }), "is a Windows program for machine 0x14c, not x64"],
    [peFile({ magic: 0x10b }), "is a Windows program that is not 64-bit"],
    [peFile({ cut: true }), "is a cut Windows program"],
    [peFile().subarray(0, 0x100), "is a Windows program with a cut header"],
  ])("another file is named: %#", (file, problem) => {
    expect(peProblem(file, file.length)).toBe(problem);
  });

  const required = Object.fromEntries(windowsRequiredFiles.map((path) => [path, peFile()]));
  const good = { ...required, "whaleshark-server.cmd": windowsLauncherText, "lib/main.js": "x" };

  test("a bundle with every file Windows needs, each for x64, has no problem", () => {
    put(root, good);
    expect(windowsFilesProblem(root, listTree(root))).toBeUndefined();
  });

  test.each(windowsRequiredFiles)("a bundle without %s is refused", (path) => {
    put(root, good);
    rmSync(join(root, path));
    expect(windowsFilesProblem(root, listTree(root))).toBe(`${path} is not in the bundle`);
  });

  test("a program for another system or CPU, a cut one and one under another name are refused", () => {
    const elf = Buffer.alloc(64);
    elf.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
    for (const [path, content, problem] of [
      ["lib/other.node", elf, "lib/other.node is not a Windows program"],
      ["lib/other", elf, "lib/other is a program for another system"],
      [
        "lib/arm.dll",
        peFile({ machine: 0xaa64 }),
        "lib/arm.dll is a Windows program for machine 0xaa64, not x64",
      ],
      ["lib/cut.exe", peFile({ cut: true }), "lib/cut.exe is a cut Windows program"],
      [
        "lib/hidden.bin",
        peFile(),
        "lib/hidden.bin is a Windows program under a name that Windows does not load",
      ],
    ] as const) {
      put(root, { ...good, [path]: content });
      expect(windowsFilesProblem(root, listTree(root))).toBe(problem);
      rmSync(join(root, path));
    }
  });
});

describe("the runtime that Windows does not have by itself", () => {
  test("the libraries a program imports are read from its import table", () => {
    expect(peImports(peFile({ imports: ["KERNEL32.dll", "VCRUNTIME140.dll"] }))).toEqual([
      "KERNEL32.dll",
      "VCRUNTIME140.dll",
    ]);
    expect(peImports(peFile())).toEqual([]);
    expect(peImports(Buffer.from("not a program"))).toEqual([]);
  });

  test("the notices name it, its address and every file that imports it", () => {
    put(root, {
      "a/needs.dll": peFile({ imports: ["MSVCP140.dll"] }),
      "a/also.node": peFile({ imports: ["kernel32.dll", "vcruntime140_1.dll"] }),
      "a/plain.exe": peFile({ imports: ["KERNEL32.dll"] }),
      "a/text.js": "vcruntime140.dll",
    });
    const needing = needsVisualCpp(root, listTree(root));
    expect(needing).toEqual(["a/also.node", "a/needs.dll"]);
    const notice = visualCppNotice(needing);
    expect(notice).toContain(visualCppName);
    expect(notice).toContain(
      "https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist",
    );
    expect(notice).toContain("  a/also.node\n  a/needs.dll\n");
    expect(visualCppNotice([])).toContain("No file of this folder imports it.");
  });
});
