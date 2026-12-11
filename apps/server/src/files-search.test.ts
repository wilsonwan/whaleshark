import { appendFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { errorCode } from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import {
  expectNoneOf,
  failure,
  hasMkfifo,
  makeFifo,
  releasePipe,
  useHarness,
  type Harness,
} from "./files-test-support.ts";
import { commitAll, git, initRepository, pathWith, writeGitWrapper } from "./git-test-support.ts";
import { withTimeout } from "./test-support.ts";

vi.setConfig({ testTimeout: 120_000 });

const harness = useHarness();

type Found = Awaited<ReturnType<Harness["search"]>>;

const paths = (found: Found) => found.files.map((file) => file.path);

const latin1PathInProject = (h: Harness, name: string) =>
  Buffer.concat([Buffer.from(`${h.project}/`), Buffer.from(name, "latin1")]);

describe("what a search finds", () => {
  test("a repository gives tracked and untracked matches, never ignored ones", async () => {
    const h = harness();
    initRepository(h.baseEnv, h.project);
    h.write(".gitignore", "*.log\n");
    h.write("tracked.txt", "needle tracked\n");
    commitAll(h.baseEnv, h.project);
    h.write("untracked.txt", "needle untracked\n");
    h.write("ignored.log", "needle ignored\n");
    const found = await h.search("needle");
    expect(paths(found)).toEqual(["tracked.txt", "untracked.txt"]);
    expect(found.complete).toBe(true);
    expect(found.skipped).toBe(0);
  });

  test("a plain folder honours its .gitignore, and searches node_modules without one", async () => {
    const h = harness();
    h.write(".gitignore", "*.txt\n");
    h.write("a.txt", "needle\n");
    h.write("a.js", "needle\n");
    h.write("node_modules/pkg/index.js", "needle\n");
    expect(paths(await h.search("needle"))).toEqual(["a.js", "node_modules/pkg/index.js"]);
    const bare = harness();
    bare.write("node_modules/pkg/index.js", "needle\n");
    expect(paths(await bare.search("needle"))).toEqual(["node_modules/pkg/index.js"]);
  });

  test("a bare repository is searched as a plain folder", async () => {
    const h = harness();
    git(h.baseEnv, h.project, "init", "-q", "--bare");
    h.write("needle.txt", "needle\n");
    expect(paths(await h.search("needle"))).toEqual(["needle.txt"]);
  });

  test("a project that is a subfolder of its repository gets matches only below it, with paths from it", async () => {
    const h = harness({ project: "repo/pkg" });
    initRepository(h.baseEnv, join(h.root, "repo"));
    h.write("../top.txt", "needle top\n");
    h.write("inside.txt", "needle inside\n");
    h.write("src/deep.txt", "needle deep\n");
    commitAll(h.baseEnv, join(h.root, "repo"));
    h.write("src/untracked.txt", "needle untracked\n");
    expect(paths(await h.search("needle"))).toEqual([
      "inside.txt",
      "src/deep.txt",
      "src/untracked.txt",
    ]);
    expect(paths(await h.search("needle", { path: "src" }))).toEqual([
      "src/deep.txt",
      "src/untracked.txt",
    ]);
  });

  test.each(["repository", "plain folder"])(
    "a path searches only below it, with paths still from the root, in a %s",
    async (kind) => {
      const h = harness();
      if (kind === "repository") initRepository(h.baseEnv, h.project);
      h.write("root.txt", "needle\n");
      h.write("a/one.txt", "needle\n");
      h.write("a/b/two.txt", "needle\n");
      h.write("c/three.txt", "needle\n");
      expect(paths(await h.search("needle", { path: "a" }))).toEqual(["a/b/two.txt", "a/one.txt"]);
      expect(paths(await h.search("needle", { path: "a/b" }))).toEqual(["a/b/two.txt"]);
      expect(paths(await h.search("needle"))).toEqual([
        "a/b/two.txt",
        "a/one.txt",
        "c/three.txt",
        "root.txt",
      ]);
    },
  );

  test("a folder name that holds a line end is a prefix like any other", async () => {
    const h = harness();
    initRepository(h.baseEnv, h.project);
    h.write("odd\nname/inner.txt", "needle\n");
    expect(paths(await h.search("needle", { path: "odd\nname" }))).toEqual(["odd\nname/inner.txt"]);
  });

  test("ignores case unless asked not to", async () => {
    const h = harness();
    h.write("a.txt", "lower needle\nUPPER NEEDLE\n");
    const insensitive = await h.search("NeEdLe");
    expect(insensitive.files[0]!.lines.map((line) => line.line)).toEqual([1, 2]);
    const sensitive = await h.search("needle", { caseSensitive: true });
    expect(sensitive.files[0]!.lines.map((line) => line.line)).toEqual([1]);
    expect((await h.search("NEEDLE", { caseSensitive: false })).files[0]!.lines).toHaveLength(2);
    expect((await h.search("Needle", { caseSensitive: true })).files).toEqual([]);
  });

  test("a query with a bracket is text unless it is a regular expression, and a bad expression is refused", async () => {
    const h = harness();
    h.write("a.txt", "call a(b) now\nab\n");
    const literal = await h.search("a(b");
    expect(literal.files[0]!.lines).toEqual([
      { line: 1, text: "call a(b) now", cut: "none", column: 5, length: 3 },
    ]);
    expect(await failure(h.search("a(b", { regex: true }))).toEqual({
      code: errorCode.invalidParams,
      message: "The regular expression is not valid.",
    });
    const expression = await h.search("a\\(?b", { regex: true });
    expect(expression.files[0]!.lines.map((line) => [line.line, line.column, line.length])).toEqual(
      [
        [1, 5, null],
        [2, 0, null],
      ],
    );
    expect(h.logs).toHaveLength(1);
    expect(h.logs[0]).toMatch(
      /^files\.search on project "p" failed with invalid_params after \d+ ms$/,
    );
  });

  test("a query that looks like an option is searched as text", async () => {
    const h = harness();
    h.write("a.txt", "use --version or -n here\n");
    for (const query of ["--version", "-n", "-e foo", "--"]) {
      expect(paths(await h.search(query))).toEqual(query === "-e foo" ? [] : ["a.txt"]);
    }
  });

  test("a regular expression finds an empty line, and its text is empty", async () => {
    const h = harness();
    h.write("a.txt", "first\n\nthird\n");
    const found = await h.search("^$", { regex: true });
    expect(found.files[0]!.lines[0]).toEqual({
      line: 2,
      text: "",
      cut: "none",
      column: 0,
      length: null,
    });
  });

  test("no match is a result with no files, not an error", async () => {
    const h = harness();
    h.write("a.txt", "nothing\n");
    expect(await h.search("absent")).toEqual({ files: [], complete: true, skipped: 0 });
  });

  test("gives the line number, the text, and the column and length of the first match", async () => {
    const h = harness();
    h.write("a.txt", "one\n  two needle needle\nthree\n");
    const found = await h.search("NEEDLE");
    expect(found).toEqual({
      files: [
        {
          path: "a.txt",
          lines: [{ line: 2, text: "  two needle needle", cut: "none", column: 6, length: 6 }],
          more: 0,
        },
      ],
      complete: true,
      skipped: 0,
    });
  });

  test("counts columns in UTF-16 units of the sent text, after multi-byte characters", async () => {
    const h = harness();
    h.write("a.txt", "日本語 😀 Straße needle ünï\n");
    const found = await h.search("NEEDLE");
    const [line] = found.files[0]!.lines;
    expect(line!.text.slice(line!.column, line!.column + line!.length!)).toBe("needle");
    expect(line!.column).toBe(14);
  });

  test("cuts a line of 5 MB to 400 characters around the match, with the column on it", async () => {
    const h = harness();
    const before = "ab".repeat(2_000_000);
    const after = "cd".repeat(500_000);
    h.write("min.js", `${before}NEEDLE${after}\nshort needle\n`);
    const found = await h.search("needle");
    const [long, short] = found.files[0]!.lines;
    expect(long!.cut).toBe("both");
    expect(Array.from(long!.text)).toHaveLength(400);
    expect(long!.column).toBe(100);
    expect(long!.text.slice(long!.column, long!.column + long!.length!)).toBe("NEEDLE");
    expect(long!.text.slice(0, 100)).toBe("ab".repeat(50));
    expect(short).toEqual({ line: 2, text: "short needle", cut: "none", column: 6, length: 6 });
  });

  test("cuts only the end for a match near the start, and only the start for one near the end", async () => {
    const h = harness();
    h.write("a.txt", `needle ${"x".repeat(600)}\n${"y".repeat(600)} needle\n`);
    const [early, late] = (await h.search("needle")).files[0]!.lines;
    expect(early).toMatchObject({ cut: "end", column: 0, length: 6 });
    expect(early!.text).toBe(`needle ${"x".repeat(393)}`);
    expect(late).toMatchObject({ cut: "start", length: 6 });
    expect(late!.text.slice(late!.column, late!.column + 6)).toBe("needle");
    expect(late!.column).toBe(100);
    expect(late!.text).toBe(`${"y".repeat(99)} needle`);
  });

  test("a line of exactly 400 characters is sent whole, and one of 401 is cut", async () => {
    const h = harness();
    h.write("a.txt", `${"a".repeat(394)}needle\n${"a".repeat(395)}needle\n`);
    const [whole, cut] = (await h.search("needle")).files[0]!.lines;
    expect(whole).toMatchObject({ cut: "none", column: 394 });
    expect(whole!.text).toHaveLength(400);
    expect(cut).toMatchObject({ cut: "start" });
    expect(cut!.text).toHaveLength(106);
  });

  test("cuts by characters, never inside a surrogate pair", async () => {
    const h = harness();
    h.write("a.txt", `${"😀".repeat(300)}needle${"😀".repeat(300)}\n`);
    const [line] = (await h.search("needle")).files[0]!.lines;
    expect(line!.cut).toBe("both");
    expect(Array.from(line!.text)).toHaveLength(400);
    expect(line!.column).toBe(200);
    expect(line!.text.slice(line!.column, line!.column + 6)).toBe("needle");
    expect(() => encodeURIComponent(line!.text)).not.toThrow();
  });
});

describe("what a search never reads", () => {
  test.each(["repository", "plain folder"])(
    "no link, no binary file and no .git folder, in a %s",
    async (kind) => {
      const h = harness();
      if (kind === "repository") initRepository(h.baseEnv, h.project);
      const outside = join(h.root, "outside");
      mkdirSync(join(outside, "dir"), { recursive: true });
      writeFileSync(join(outside, "secret.txt"), "needle outside\n");
      writeFileSync(join(outside, "dir", "deeper.txt"), "needle outside dir\n");
      symlinkSync(join(outside, "secret.txt"), join(h.project, "file-link"));
      symlinkSync(join(outside, "dir"), join(h.project, "folder-link"));
      h.write("real.txt", "needle inside\n");
      symlinkSync("real.txt", join(h.project, "inside-link"));
      h.write("binary.dat", Buffer.from("needle\u0000binary\n"));
      h.write("nested/.git/config", "needle in git\n");
      h.write("nested/x.txt", "needle nested\n");
      expect(paths(await h.search("needle"))).toEqual(["nested/x.txt", "real.txt"]);
    },
  );

  test("a folder named .GIT is searched by Git and left out, uncounted", async () => {
    const h = harness();
    h.write(".GIT/inner.txt", "needle\n");
    h.write("a/.Git/inner.txt", "needle\n");
    h.write("kept.txt", "needle\n");
    expect(await h.search("needle")).toEqual({
      files: [
        {
          path: "kept.txt",
          lines: [{ line: 1, text: "needle", cut: "none", column: 0, length: 6 }],
          more: 0,
        },
      ],
      complete: true,
      skipped: 0,
    });
  });

  test.skipIf(!hasMkfifo)(
    "a named pipe with no writer does not hold the search (skipped without mkfifo)",
    async () => {
      for (const repository of [true, false]) {
        const h = harness();
        if (repository) initRepository(h.baseEnv, h.project);
        const pipe = join(h.project, "pipe");
        makeFifo(pipe);
        h.write("a.txt", "needle\n");
        try {
          const found = await withTimeout(h.search("needle"), 10_000, "a search beside a pipe");
          expect(paths(found)).toEqual(["a.txt"]);
        } finally {
          releasePipe(pipe);
        }
      }
    },
  );

  test("a file name and a line that are not valid UTF-8 are counted in skipped", async () => {
    const h = harness();
    h.write("good.txt", "needle one\n");
    h.write(
      "mixed.txt",
      Buffer.concat([Buffer.from("needle bad \xff\xfe\n", "latin1"), Buffer.from("needle fine\n")]),
    );
    writeFileSync(latin1PathInProject(h, "bad-\xff-name.txt"), "needle named\nneedle twice\n");
    const found = await h.search("needle");
    expect(paths(found)).toEqual(["good.txt", "mixed.txt"]);
    expect(found.files[1]!.lines.map((line) => line.line)).toEqual([2]);
    expect(found.skipped).toBe(3);
    expect(found.complete).toBe(true);
  });

  test("a folder whose own name is not valid UTF-8 skips what is below it", async () => {
    const h = harness();
    const odd = latin1PathInProject(h, "odd-\xff");
    mkdirSync(odd);
    writeFileSync(Buffer.concat([odd, Buffer.from("/inner.txt")]), "needle\n");
    h.write("kept.txt", "needle\n");
    const found = await h.search("needle");
    expect(paths(found)).toEqual(["kept.txt"]);
    expect(found.skipped).toBe(1);
  });
});

describe("what a search refuses", () => {
  test("an unknown id, a missing folder, a file and a link outside", async () => {
    const h = harness();
    h.write("a.txt", "needle\n");
    h.mkdir("dir");
    symlinkSync(h.root, join(h.project, "outside-link"));
    expect(await failure(h.search("needle", { id: "missing" }))).toMatchObject({
      code: errorCode.notFound,
    });
    expect(await failure(h.search("needle", { path: "nope" }))).toEqual({
      code: errorCode.notFound,
      message: "This folder does not exist.",
    });
    expect(await failure(h.search("needle", { path: "a.txt" }))).toEqual({
      code: errorCode.notAFolder,
      message: "This is not a folder.",
    });
    expect(await failure(h.search("needle", { path: "outside-link" }))).toEqual({
      code: errorCode.outsideFolder,
      message: "This path leads outside the working folder.",
    });
    expect(await failure(h.search("needle", { path: "a.txt/inner" }))).toMatchObject({
      code: errorCode.notFound,
    });
    expect(paths(await h.search("needle", { path: "dir" }))).toEqual([]);
  });

  test("git missing is git_unavailable, in a repository and in a plain folder", async () => {
    for (const repository of [true, false]) {
      const h = harness({
        environment: (base, root) => {
          const empty = join(root, "empty-bin");
          mkdirSync(empty);
          return { ...base, PATH: empty };
        },
      });
      if (repository) initRepository(h.baseEnv, h.project);
      h.write("a.txt", "needle\n");
      expect((await failure(h.search("needle"))).code).toBe(errorCode.gitUnavailable);
      expect(h.logs).toHaveLength(1);
      expect(h.logs[0]).toMatch(
        /^files\.search on project "p" failed with git_unavailable after \d+ ms$/,
      );
    }
  });

  test.each([
    ["rev-parse", "rev-parse", "boom in /secret/place"],
    ["grep", "grep", "fatal: boom in /secret/place"],
  ])(
    "a failing git %s is git_failed with a fixed message, never Git's own",
    async (_, command, stderr) => {
      const h = harness({
        environment: (base, root) => {
          writeGitWrapper(
            join(root, "bin"),
            base,
            `case "$*" in *${command}*) echo "${stderr}" >&2; exit 2;; esac`,
          );
          return { ...base, PATH: pathWith(base, join(root, "bin")) };
        },
      });
      initRepository(h.baseEnv, h.project);
      h.write("secret-name.txt", "needle\n");
      const refused = await failure(h.search("needle secret"));
      expect(refused).toEqual({
        code: errorCode.gitFailed,
        message: "Git could not search this folder.",
      });
      expect(h.logs).toHaveLength(1);
      expect(h.logs[0]).toMatch(
        /^files\.search on project "p" failed with git_failed after \d+ ms$/,
      );
      expect(expectNoneOf(h.logs, [h.project, h.root, "secret", "needle"])).toEqual([]);
    },
  );

  test("a regular expression error is told apart only for a regular expression", async () => {
    const h = harness({
      environment: (base, root) => {
        writeGitWrapper(
          join(root, "bin"),
          base,
          `case "$*" in *grep*) echo "fatal: -e option, 'x': Unmatched ( or \\\\(" >&2; exit 128;; esac`,
        );
        return { ...base, PATH: pathWith(base, join(root, "bin")) };
      },
    });
    h.write("a.txt", "x\n");
    expect(await failure(h.search("x", { regex: true }))).toEqual({
      code: errorCode.invalidParams,
      message: "The regular expression is not valid.",
    });
    expect((await failure(h.search("x"))).code).toBe(errorCode.gitFailed);
  });

  test("a regular expression Git refuses after a warning is still not valid", async () => {
    const h = harness({
      environment: (base, root) => {
        writeGitWrapper(
          join(root, "bin"),
          base,
          `case "$*" in *grep*) echo "warning: a line before Git's own" >&2;; esac`,
        );
        return { ...base, PATH: pathWith(base, join(root, "bin")) };
      },
    });
    h.write("a.txt", "a(b\n");
    expect(await failure(h.search("a(b", { regex: true }))).toEqual({
      code: errorCode.invalidParams,
      message: "The regular expression is not valid.",
    });
  });

  test("a folder Git reports as dubious ownership is git_failed, not a plain folder", async () => {
    const h = harness({
      environment: (base, root) => {
        writeGitWrapper(
          join(root, "bin"),
          base,
          `case "$*" in *rev-parse*) echo "fatal: detected dubious ownership in repository at '/x'" >&2; exit 128;; esac`,
        );
        return { ...base, PATH: pathWith(base, join(root, "bin")) };
      },
    });
    h.write("a.txt", "needle\n");
    expect((await failure(h.search("needle"))).code).toBe(errorCode.gitFailed);
  });
});

describe("the user's configuration", () => {
  const settings = `[grep]
	fullName = true
	lineNumber = false
	column = false
	patternType = perl
	extendedRegexp = true
[color]
	grep = always
[submodule]
	recurse = true
`;

  async function results(configured: boolean) {
    const h = harness({
      project: "repo/pkg",
      environment: (base) => {
        if (configured) appendFileSync(join(base.HOME!, ".gitconfig"), settings);
        return base;
      },
    });
    initRepository(h.baseEnv, join(h.root, "repo"));
    h.write("../top.txt", "needle top\n");
    h.write("a.txt", "one\nsome Needle text(1)\n");
    h.write("sub/b.txt", "needle (x)\n");
    commitAll(h.baseEnv, join(h.root, "repo"));
    h.write("sub/c.txt", "another needle\n");
    return [
      await h.search("needle"),
      await h.search("needle", { caseSensitive: true }),
      await h.search("n(ee)dle|text\\(1\\)", { regex: true }),
      await h.search("(x)"),
      await h.search("needle", { path: "sub" }),
    ];
  }

  test("changes nothing in the result", async () => {
    const plain = await results(false);
    const configured = await results(true);
    expect(configured).toEqual(plain);
    expect(plain[0]!.files.map((file) => file.path)).toEqual(["a.txt", "sub/b.txt", "sub/c.txt"]);
    expect(plain[2]!.files.map((file) => file.path)).toEqual(["a.txt", "sub/b.txt", "sub/c.txt"]);
    expect(plain[3]!.files.map((file) => file.path)).toEqual(["sub/b.txt"]);
  });
});
