import { errorCode, type Message } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import {
  compareNames,
  expandHome,
  Folders,
  isInside,
  listFolder,
  listTimeoutMs,
  maxEntriesRead,
  maxFoldersListed,
  type EntryType,
  type FolderReader,
  type RawEntry,
} from "./folders.ts";
import { MethodError } from "./method-error.ts";
import { FakeClock, setupConnection, setupHandlers } from "./test-connection.ts";

const bytes = (name: string) => new TextEncoder().encode(name);

/** A node of a fake file system: a folder with children, a file, or a link to a path. */
type FakeNode =
  | { kind: "folder"; children: Map<string, FakeNode>; listable?: boolean }
  | { kind: "file" }
  | { kind: "link"; target: string };

const folder = (children: Record<string, FakeNode> = {}, listable = true): FakeNode => ({
  kind: "folder",
  children: new Map(Object.entries(children)),
  listable,
});
const file = (): FakeNode => ({ kind: "file" });
const link = (target: string): FakeNode => ({ kind: "link", target });

function failure(code: string): Error {
  return Object.assign(new Error(code), { code });
}

/**
 * A fake reader over a tree of fake nodes. Links are followed as the kernel would, and a path
 * that passes through more than 40 links is a loop. It counts the entries it hands out.
 */
class FakeReader implements FolderReader {
  root: FakeNode;
  /** Entries handed out by `entries`, for every folder. */
  handedOut = 0;
  /** Raw entries a folder gives in place of its children, such as names that are not UTF-8. */
  rawEntries = new Map<string, RawEntry[]>();

  constructor(root: FakeNode) {
    this.root = root;
  }

  /** The real path of a path and its node, following links. */
  resolve(path: string, followLast = true, depth = 0): { real: string; node: FakeNode } {
    if (depth > 40) throw failure("ELOOP");
    const parts = path.split("/").filter((part) => part !== "" && part !== ".");
    let real: string[] = [];
    let node = this.root;
    for (const [index, part] of parts.entries()) {
      if (part === "..") {
        real = real.slice(0, -1);
        node = this.resolve(`/${real.join("/")}`, true, depth + 1).node;
        continue;
      }
      if (node.kind !== "folder") throw failure("ENOTDIR");
      if (node.listable === false) throw failure("EACCES");
      const child = node.children.get(part);
      if (!child) throw failure("ENOENT");
      const last = index === parts.length - 1;
      if (child.kind === "link" && (!last || followLast)) {
        const target = child.target.startsWith("/")
          ? child.target
          : `/${[...real, child.target].join("/")}`;
        const resolved = this.resolve(target, true, depth + 1);
        real = resolved.real === "/" ? [] : resolved.real.slice(1).split("/");
        node = resolved.node;
      } else {
        real.push(part);
        node = child;
      }
    }
    return { real: `/${real.join("/")}`, node };
  }

  realPath(path: string): Promise<Uint8Array> {
    return Promise.resolve().then(() => bytes(this.resolve(path).real));
  }

  type(path: string, follow: boolean): Promise<Exclude<EntryType, "unknown">> {
    return Promise.resolve().then(() => {
      const { node } = this.resolve(path, follow);
      return node.kind === "folder" ? "folder" : node.kind === "link" ? "link" : "other";
    });
  }

  canList(path: string): Promise<boolean> {
    return Promise.resolve().then(() => {
      const { node } = this.resolve(path);
      return node.kind === "folder" && node.listable !== false;
    });
  }

  exists(path: string): Promise<boolean> {
    return Promise.resolve().then(() => {
      try {
        this.resolve(path, false);
        return true;
      } catch {
        return false;
      }
    });
  }

  async *entries(path: string): AsyncIterable<RawEntry> {
    const { real, node } = this.resolve(path);
    if (node.kind !== "folder") throw failure("ENOTDIR");
    if (node.listable === false) throw failure("EACCES");
    const raw = this.rawEntries.get(real) ?? [];
    const given: RawEntry[] = [
      ...raw,
      ...[...node.children].map(([name, child]) => ({
        name: bytes(name),
        type: (child.kind === "file" ? "other" : child.kind) as EntryType,
      })),
    ];
    for (const entry of given) {
      this.handedOut++;
      yield entry;
    }
  }
}

/** A reader whose folder `/big` gives `count` entries, made as they are read, all of one type. */
function bigReader(count: number, type: EntryType, name = (index: number) => `${index}`) {
  const reader = new FakeReader(folder({ big: folder() }));
  reader.entries = async function* (path: string) {
    if (path !== "/big") throw failure("ENOENT");
    for (let index = 0; index < count; index++) {
      reader.handedOut++;
      yield { name: bytes(name(index)), type };
    }
  };
  // Each entry of `/big` is what its type says when the listing examines it.
  const resolve = reader.resolve.bind(reader);
  reader.resolve = (path, followLast, depth) => {
    const inBig = path.startsWith("/big/") && !path.slice(5).includes("/");
    if (inBig) return { real: path, node: type === "other" ? file() : folder() };
    return resolve(path, followLast, depth);
  };
  return reader;
}

const noProjects = () => undefined;

describe("the listing's limits", () => {
  test("a folder of 25,000 entries is read up to 20,000, and the listing is truncated", async () => {
    const reader = bigReader(25_000, "other");
    const listing = await listFolder({
      reader,
      path: "/big",
      hidden: false,
      projectAt: noProjects,
    });
    expect(reader.handedOut).toBe(maxEntriesRead);
    expect(maxEntriesRead).toBe(20_000);
    expect(listing).toEqual({ entries: [], truncated: true });
  });

  test("a folder of 2,500 folders gives the first 2,000 in sort order, truncated", async () => {
    // Names are given in reverse order, so that the listing must sort them.
    const reader = bigReader(
      2500,
      "folder",
      (index) => `f${String(2499 - index).padStart(4, "0")}`,
    );
    const listing = await listFolder({
      reader,
      path: "/big",
      hidden: false,
      projectAt: noProjects,
    });
    expect(maxFoldersListed).toBe(2000);
    expect(listing.truncated).toBe(true);
    expect(listing.entries).toHaveLength(2000);
    expect(listing.entries.map((entry) => entry.name)).toEqual(
      Array.from({ length: 2000 }, (_, index) => `f${String(index).padStart(4, "0")}`),
    );
  });

  test("a folder of exactly 2,000 folders is not truncated", async () => {
    const reader = bigReader(2000, "folder");
    const listing = await listFolder({
      reader,
      path: "/big",
      hidden: false,
      projectAt: noProjects,
    });
    expect(listing.entries).toHaveLength(2000);
    expect(listing.truncated).toBe(false);
  });

  test("a folder of 19,999 files is not truncated", async () => {
    const reader = bigReader(19_999, "other");
    const listing = await listFolder({
      reader,
      path: "/big",
      hidden: false,
      projectAt: noProjects,
    });
    expect(listing).toEqual({ entries: [], truncated: false });
  });
});

describe("sorting", () => {
  test("names sort ignoring case, with ties in byte order", async () => {
    const names = ["b", "B", "a", "A", "a1", "_x", "Zeta", "zebra", "é", "É", "🐋", "￮", "10", "9"];
    const children = Object.fromEntries(names.map((name) => [name, folder()]));
    const reader = new FakeReader(folder({ top: folder(children) }));
    const listing = await listFolder({
      reader,
      path: "/top",
      hidden: false,
      projectAt: noProjects,
    });
    expect(listing.entries.map((entry) => entry.name)).toEqual([
      "10",
      "9",
      // Names are compared in lower case, where `_` comes before every letter.
      "_x",
      "A",
      "a",
      "a1",
      "B",
      "b",
      "zebra",
      "Zeta",
      "É",
      "é",
      // In byte order U+FFEE comes before U+1F40B, although UTF-16 orders them the other way.
      "￮",
      "🐋",
    ]);
    expect(compareNames("a", "B")).toBeLessThan(0);
    expect(compareNames("B", "b")).toBeLessThan(0);
    expect(compareNames("b", "b")).toBe(0);
  });
});

describe("what a listing shows", () => {
  const tree = () =>
    new FakeReader(
      folder({
        top: folder({
          a: folder(),
          B: folder(),
          ".c": folder(),
          d: file(),
          "link-a": link("a"),
          broken: link("nowhere"),
          "link-d": link("d"),
          loop1: link("loop2"),
          loop2: link("loop1"),
          locked: folder({ inner: folder() }, false),
          repo: folder({ ".git": folder() }),
          worktree: folder({ ".git": file() }),
        }),
      }),
    );

  test("folders and links to folders, without hidden ones unless asked", async () => {
    const reader = tree();
    reader.rawEntries.set("/top", [{ name: new Uint8Array([0xff, 0xfe]), type: "folder" }]);
    const listing = await listFolder({
      reader,
      path: "/top",
      hidden: false,
      projectAt: noProjects,
    });
    const plain = { git: false, link: false, readable: true };
    expect(listing).toEqual({
      entries: [
        { name: "a", ...plain },
        { name: "B", ...plain },
        { name: "link-a", ...plain, link: true },
        { name: "locked", ...plain, readable: false },
        { name: "repo", ...plain, git: true },
        { name: "worktree", ...plain, git: true },
      ],
      truncated: false,
    });
    const withHidden = await listFolder({
      reader,
      path: "/top",
      hidden: true,
      projectAt: noProjects,
    });
    expect(withHidden.entries.map((entry) => entry.name)).toEqual([
      ".c",
      "a",
      "B",
      "link-a",
      "locked",
      "repo",
      "worktree",
    ]);
  });

  test("an entry that disappears while the folder is read is left out, and the rest are listed", async () => {
    const reader = tree();
    const original = reader.canList.bind(reader);
    reader.canList = (path) =>
      path === "/top/a" ? Promise.reject(failure("ENOENT")) : original(path);
    const listing = await listFolder({
      reader,
      path: "/top",
      hidden: false,
      projectAt: noProjects,
    });
    expect(listing.entries.map((entry) => entry.name)).toEqual([
      "B",
      "link-a",
      "locked",
      "repo",
      "worktree",
    ]);
  });

  test("an entry whose type the folder does not give is examined", async () => {
    const reader = new FakeReader(folder({ top: folder({ odd: folder(), note: file() }) }));
    reader.entries = async function* () {
      yield { name: bytes("odd"), type: "unknown" };
      yield { name: bytes("note"), type: "unknown" };
    };
    const listing = await listFolder({
      reader,
      path: "/top",
      hidden: false,
      projectAt: noProjects,
    });
    expect(listing.entries.map((entry) => entry.name)).toEqual(["odd"]);
  });

  test("entries are marked with the project at their real path, a link's by its target", async () => {
    const reader = tree();
    const projects = new Map([
      ["/top/a", "project-a"],
      ["/top/repo", "project-repo"],
    ]);
    const listing = await listFolder({
      reader,
      path: "/top",
      hidden: false,
      projectAt: (path) => projects.get(path),
    });
    expect(
      Object.fromEntries(listing.entries.map((entry) => [entry.name, entry.project ?? null])),
    ).toEqual({
      a: "project-a",
      B: null,
      "link-a": "project-a",
      locked: null,
      repo: "project-repo",
      worktree: null,
    });
  });
});

describe("folders", () => {
  const home = "/home/ada";
  const setup = (reader: FolderReader, clock = new FakeClock()) => ({
    clock,
    folders: new Folders({
      reader,
      home,
      dataDir: "/home/ada/.whaleshark",
      projectAt: (path) => (path === "/home/ada/code" ? "project-code" : undefined),
      clock,
    }),
  });
  const tree = () =>
    new FakeReader(
      folder({
        home: folder({
          ada: folder({
            ".whaleshark": folder({ backups: folder() }),
            code: folder({ app: folder() }),
            "to-code": link("code"),
            notes: file(),
            locked: folder({}, false),
          }),
        }),
      }),
    );

  async function refusal(promise: Promise<unknown>) {
    const error = await promise.then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(error).toBeInstanceOf(MethodError);
    return { code: (error as MethodError).code, message: (error as MethodError).message };
  }

  test("no path lists the home folder, and ~ is the home folder", async () => {
    const { folders } = setup(tree());
    const listing = await folders.list({});
    expect(listing).toEqual({
      path: "/home/ada",
      parent: "/home",
      home: "/home/ada",
      entries: [
        { name: "code", git: false, link: false, readable: true, project: "project-code" },
        { name: "locked", git: false, link: false, readable: false },
        { name: "to-code", git: false, link: true, readable: true, project: "project-code" },
      ],
      truncated: false,
    });
    expect(await folders.list({ path: "~" })).toEqual(listing);
  });

  test("a path is resolved to its real path, and the root has no parent", async () => {
    const { folders } = setup(tree());
    for (const path of ["~/code", "~/code/../code/", "/home//ada/./code", "~/to-code"]) {
      const listing = await folders.list({ path });
      expect(listing, path).toMatchObject({
        path: "/home/ada/code",
        parent: "/home/ada",
        project: "project-code",
      });
    }
    expect(await folders.list({ path: "/" })).toMatchObject({ path: "/", parent: null });
  });

  test("refusals name the folder", async () => {
    const { folders } = setup(tree());
    expect(await refusal(folders.list({ path: "~/gone" }))).toEqual({
      code: errorCode.notFound,
      message: "The folder /home/ada/gone does not exist",
    });
    expect(await refusal(folders.list({ path: "~/notes/x" }))).toMatchObject({
      code: errorCode.notFound,
    });
    expect(await refusal(folders.list({ path: "~/notes" }))).toEqual({
      code: errorCode.notAFolder,
      message: "/home/ada/notes is not a folder",
    });
    expect(await refusal(folders.list({ path: "~/locked" }))).toEqual({
      code: errorCode.permissionDenied,
      message: "You cannot list the folder /home/ada/locked",
    });
  });

  test("a real path that is not UTF-8 cannot be listed or added", async () => {
    const reader = tree();
    reader.realPath = () => Promise.resolve(new Uint8Array([0x2f, 0xff]));
    const { folders } = setup(reader);
    expect(await refusal(folders.list({ path: "/odd" }))).toEqual({
      code: errorCode.notAllowed,
      message: "The real path of /odd is not valid UTF-8",
    });
    reader.type = () => Promise.resolve("folder");
    reader.canList = () => Promise.resolve(true);
    expect(await refusal(folders.checkProjectFolder("/odd"))).toMatchObject({
      code: errorCode.notAllowed,
    });
  });

  test("a project folder is checked in order", async () => {
    const { folders } = setup(tree());
    expect(await folders.checkProjectFolder("~/to-code")).toBe("/home/ada/code");
    expect(await folders.checkProjectFolder("~")).toBe("/home/ada");
    expect((await refusal(folders.checkProjectFolder("~/gone"))).code).toBe(errorCode.notFound);
    expect((await refusal(folders.checkProjectFolder("~/notes"))).code).toBe(errorCode.notAFolder);
    expect((await refusal(folders.checkProjectFolder("~/locked"))).code).toBe(
      errorCode.permissionDenied,
    );
    for (const [path, real] of [
      ["~/.whaleshark", "/home/ada/.whaleshark"],
      ["/home/ada/code/../.whaleshark/", "/home/ada/.whaleshark"],
      ["~/.whaleshark/backups", "/home/ada/.whaleshark/backups"],
    ] as const) {
      expect(await refusal(folders.checkProjectFolder(path)), path).toEqual({
        code: errorCode.notAllowed,
        message: `${real} is the server's data folder, or inside it, so it cannot be a project`,
      });
    }
  });
});

describe("the time limit", () => {
  /** A reader whose every call waits forever, as a mount that stopped answering. */
  function hungReader(): FolderReader & { calls: number } {
    const never = <T>() => new Promise<T>(() => {});
    const reader = {
      calls: 0,
      realPath: () => {
        reader.calls++;
        return never<Uint8Array>();
      },
      type: () => never<Exclude<EntryType, "unknown">>(),
      canList: () => never<boolean>(),
      exists: () => never<boolean>(),
      entries: () => ({
        [Symbol.asyncIterator]: () => ({ next: () => never<IteratorResult<RawEntry>>() }),
      }),
    };
    return reader;
  }

  test("a reader that never answers gives timed_out after 10 seconds of the clock", async () => {
    const clock = new FakeClock();
    const folders = new Folders({
      reader: hungReader(),
      home: "/home/ada",
      dataDir: "/home/ada/.whaleshark",
      projectAt: () => undefined,
      clock,
    });
    let settled: unknown;
    const listing = folders.list({ path: "/mnt/remote" }).then(
      () => "listed",
      (error: unknown) => error,
    );
    void listing.then((value) => (settled = value));
    clock.advance(listTimeoutMs - 1);
    await Promise.resolve();
    expect(settled).toBeUndefined();
    clock.advance(1);
    const error = (await listing) as MethodError;
    expect(error).toBeInstanceOf(MethodError);
    expect({ code: error.code, message: error.message }).toEqual({
      code: "timed_out",
      message: "Listing /mnt/remote took more than 10 seconds",
    });
    expect(listTimeoutMs).toBe(10_000);
  });

  test("a listing that waits forever blocks no other request, on its connection or another", async () => {
    const clock = new FakeClock();
    const handlers = setupHandlers({ reader: hungReader(), clock });
    const first = setupConnection({ handlers, clock });
    const second = setupConnection({ handlers, clock });
    first.hello();
    second.hello();
    first.request(1, "folders.list", { path: "/mnt/remote" });
    second.request(2, "ping");
    first.request(3, "ping");
    const replies = (sent: Message[]) => sent.filter((message) => message.type === "reply");
    expect(replies(second.sent)).toEqual([{ type: "reply", id: 2, result: {} }]);
    expect(replies(first.sent)).toEqual([{ type: "reply", id: 3, result: {} }]);
    clock.advance(listTimeoutMs);
    await new Promise((resolve) => setImmediate(resolve));
    expect(replies(first.sent)).toContainEqual({
      type: "reply",
      id: 1,
      error: { code: "timed_out", message: "Listing /mnt/remote took more than 10 seconds" },
    });
    expect(first.logs).toEqual([]);
    expect(first.connection.state).toBe("open");
  });
});

describe("paths", () => {
  test("a leading ~ is the home folder", () => {
    expect(expandHome("~", "/home/ada")).toBe("/home/ada");
    expect(expandHome("~/", "/home/ada")).toBe("/home/ada/");
    expect(expandHome("~/code/x", "/home/ada")).toBe("/home/ada/code/x");
    expect(expandHome("/srv/~/x", "/home/ada")).toBe("/srv/~/x");
  });

  test("a path is inside a folder when it is the folder or below it", () => {
    expect(isInside("/home/ada/.whaleshark", "/home/ada/.whaleshark")).toBe(true);
    expect(isInside("/home/ada/.whaleshark/x", "/home/ada/.whaleshark")).toBe(true);
    expect(isInside("/home/ada/.whaleshark2", "/home/ada/.whaleshark")).toBe(false);
    expect(isInside("/home/ada", "/home/ada/.whaleshark")).toBe(false);
    expect(isInside("/anything", "/")).toBe(true);
  });
});
