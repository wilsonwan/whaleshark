import { mkdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  expectNoneOf,
  failure,
  hasMkfifo,
  makeFifo,
  useHarness,
  type Harness,
} from "./files-test-support.ts";
import type { FilesSystem } from "./files-system.ts";
import { initRepository } from "./git-test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

const outsideMessage = "This path leads outside the working folder.";

function setup(h: Harness): { outside: string } {
  const outside = join(h.root, "outside");
  mkdirSync(join(outside, "sub"), { recursive: true });
  writeFileSync(join(outside, "secret.txt"), "TOP SECRET");
  writeFileSync(join(outside, "sub", "deeper.txt"), "DEEP SECRET");
  initRepository(h.baseEnv, h.project);
  h.write("real.txt", "inside content");
  h.write("dir/inner.txt", "inner content");
  const link = (target: string, name: string) => symlinkSync(target, join(h.project, name));
  link("real.txt", "to-file");
  link("dir", "to-dir");
  link(join(outside, "secret.txt"), "to-outside-file");
  link("../outside/secret.txt", "to-outside-relative");
  link(outside, "linked");
  link(join(h.project, ".git", "config"), "to-git-config");
  link(".git", "to-git-folder");
  link("missing.txt", "to-missing");
  link("self", "self");
  link("to-file", "chain");
  link("to-outside-file", "chain-outside");
  mkdirSync(join(h.project, "dir", "nested"));
  symlinkSync(outside, join(h.project, "dir", "nested", "inner-link"));
  return { outside };
}

describe("links", () => {
  test("gives each link its real path's kind and target", async () => {
    const h = harness();
    setup(h);
    const listed = await h.list();
    const links = Object.fromEntries(
      listed.entries.flatMap((entry) => (entry.kind === "link" ? [[entry.name, entry.link]] : [])),
    );
    expect(links).toEqual({
      "to-file": { to: "file", target: "real.txt" },
      "to-dir": { to: "folder", target: "dir" },
      "to-outside-file": { to: "outside", target: null },
      "to-outside-relative": { to: "outside", target: null },
      linked: { to: "outside", target: null },
      "to-git-config": { to: "outside", target: null },
      "to-git-folder": { to: "outside", target: null },
      "to-missing": { to: "broken", target: null },
      self: { to: "broken", target: null },
      chain: { to: "file", target: "real.txt" },
      "chain-outside": { to: "outside", target: null },
    });
  });

  test.skipIf(!hasMkfifo)(
    "gives a link to a named pipe the kind other (skipped without mkfifo)",
    async () => {
      const h = harness();
      makeFifo(join(h.project, "pipe"));
      symlinkSync("pipe", join(h.project, "to-pipe"));
      const listed = await h.list();
      expect(listed.entries).toContainEqual({
        name: "to-pipe",
        kind: "link",
        link: { to: "other", target: "pipe" },
      });
    },
  );

  test("reads a file through a link inside the root, and lists a folder through one", async () => {
    const h = harness();
    setup(h);
    expect((await h.read("to-file")).content).toEqual({ kind: "text", text: "inside content" });
    expect((await h.read("chain")).content).toEqual({ kind: "text", text: "inside content" });
    expect((await h.read("to-dir/inner.txt")).content).toEqual({
      kind: "text",
      text: "inner content",
    });
    const listed = await h.list("to-dir");
    expect(listed.path).toBe("to-dir");
    expect(listed.entries.map((entry) => entry.name)).toEqual(["nested", "inner.txt"]);
  });

  test("refuses every path that leads outside the root through a link at any part of it", async () => {
    const h = harness();
    setup(h);
    const paths = [
      "to-outside-file",
      "to-outside-relative",
      "chain-outside",
      "linked",
      "linked/secret.txt",
      "linked/sub",
      "linked/sub/deeper.txt",
      "dir/nested/inner-link",
      "dir/nested/inner-link/secret.txt",
      "to-dir/nested/inner-link/sub/deeper.txt",
      "to-git-config",
      "to-git-folder",
      "to-git-folder/config",
    ];
    for (const path of paths) {
      expect(await failure(h.read(path)), `read ${path}`).toEqual({
        code: errorCode.outsideFolder,
        message: outsideMessage,
      });
    }
    for (const path of ["linked", "linked/sub", "dir/nested/inner-link", "to-git-folder"]) {
      expect(await failure(h.list(path)), `list ${path}`).toEqual({
        code: errorCode.outsideFolder,
        message: outsideMessage,
      });
    }
    expect(expectNoneOf(h.logs, [h.root, "secret", "linked", "inner-link"])).toEqual([]);
  });

  test("refuses a broken link and a loop as not found", async () => {
    const h = harness();
    setup(h);
    for (const path of ["to-missing", "self", "self/x"]) {
      expect((await failure(h.read(path))).code).toBe(errorCode.notFound);
    }
  });

  test("opens nothing outside the root for a path through a link out", async () => {
    const opened: string[] = [];
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        open: (path) => {
          opened.push(path.toString());
          return base.open(path);
        },
      }),
    });
    const { outside } = setup(h);
    await failure(h.read("linked/secret.txt"));
    await failure(h.read("to-outside-file"));
    await failure(h.read("to-git-config"));
    expect(opened).toEqual([]);
    expect(opened.some((path) => path.startsWith(outside))).toBe(false);
    await h.read("to-file");
    expect(opened).toEqual([join(h.project, "real.txt")]);
  });

  test("reads nothing when the last part becomes a link out between the check and the open", async () => {
    const reads: string[] = [];
    let swap: (() => void) | undefined;
    const h = harness({
      system: (base): FilesSystem => ({
        ...base,
        open: async (path) => {
          swap?.();
          const file = await base.open(path);
          return {
            ...file,
            read: (...args) => {
              reads.push(path.toString());
              return file.read(...args);
            },
          };
        },
      }),
    });
    const { outside } = setup(h);
    swap = () => {
      unlinkSync(join(h.project, "real.txt"));
      symlinkSync(join(outside, "secret.txt"), join(h.project, "real.txt"));
    };
    expect(await failure(h.read("real.txt"))).toEqual({
      code: errorCode.notAFile,
      message: "This is not a regular file, so it cannot be shown.",
    });
    expect(reads).toEqual([]);
  });
});
