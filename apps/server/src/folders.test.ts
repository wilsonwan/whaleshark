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
  maxRunningListings,
  type EntryType,
  type FolderReader,
  type FsPath,
  type RawEntry,
} from "./folders.ts";
import { MethodError } from "./method-error.ts";
import { FakeClock, setupConnection, setupHandlers } from "./test-connection.ts";

const bytes = (name: string) => Buffer.from(name);
const text = (path: FsPath) => (typeof path === "string" ? path : path.toString());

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

class FakeReader implements FolderReader {
  root: FakeNode;
  handedOut = 0;
  rawEntries = new Map<string, RawEntry[]>();

  constructor(root: FakeNode) {
    this.root = root;
  }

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

  checked: string[] = [];

  realPath(path: FsPath): Promise<Buffer> {
    return Promise.resolve().then(() => bytes(this.resolve(text(path)).real));
  }

  type(path: FsPath, follow: boolean): Promise<Exclude<EntryType, "unknown">> {
    return Promise.resolve().then(() => {
      this.checked.push(text(path));
      const { node } = this.resolve(text(path), follow);
      return node.kind === "folder" ? "folder" : node.kind === "link" ? "link" : "other";
    });
  }

  canList(path: FsPath): Promise<boolean> {
    return Promise.resolve().then(() => {
      this.checked.push(text(path));
      const { node } = this.resolve(text(path));
      return node.kind === "folder" && node.listable !== false;
    });
  }

  exists(path: FsPath): Promise<boolean> {
    return Promise.resolve().then(() => {
      try {
        this.resolve(text(path), false);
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

function bigReader(count: number, type: EntryType, name = (index: number) => `${index}`) {
  const reader = new FakeReader(folder({ big: folder() }));
  reader.entries = async function* (path: string) {
    if (path !== "/big") throw failure("ENOENT");
    for (let index = 0; index < count; index++) {
      reader.handedOut++;
      yield { name: bytes(name(index)), type };
    }
  };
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
      text(path) === "/top/a" ? Promise.reject(failure("ENOENT")) : original(path);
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
    reader.realPath = () => Promise.resolve(Buffer.from([0x2f, 0xff]));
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

  test("a project folder is checked in order, each check on its real path", async () => {
    const reader = tree();
    const { folders } = setup(reader);
    expect(await folders.checkProjectFolder("~/to-code")).toBe("/home/ada/code");
    expect(reader.checked).toEqual(["/home/ada/code", "/home/ada/code"]);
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
        message: `${real} is the server's data folder, or inside it, so it cannot be added`,
      });
    }
  });

  test("a real path that holds a control character cannot be added, and is still listed and opened", async () => {
    const reader = new FakeReader(
      folder({
        home: folder({
          ada: folder({
            "tab\there": folder({ inner: folder() }),
            "line\nfeed": folder(),
            "del\u007f": folder(),
            "c1\u0085": folder(),
          }),
        }),
      }),
    );
    const { folders } = setup(reader);
    for (const path of ["~/tab\there", "~/tab\there/inner", "~/line\nfeed", "~/del\u007f"]) {
      expect(await refusal(folders.checkProjectFolder(path)), JSON.stringify(path)).toEqual({
        code: errorCode.notAllowed,
        message: `The real path of ${expandHome(path, home)} holds a control character, so it cannot be added`,
      });
    }
    // U+0085 is a control character, but not one the rule names.
    expect(await folders.checkProjectFolder("~/c1\u0085")).toBe("/home/ada/c1\u0085");
    expect((await folders.list({})).entries.map((entry) => entry.name)).toEqual([
      "c1\u0085",
      "del\u007f",
      "line\nfeed",
      "tab\there",
    ]);
    expect((await folders.list({ path: "~/tab\there" })).entries).toMatchObject([
      { name: "inner" },
    ]);
  });
});

describe("the time limit", () => {
  function hungReader(): FolderReader & { calls: number } {
    const never = <T>() => new Promise<T>(() => {});
    const reader = {
      calls: 0,
      realPath: () => {
        reader.calls++;
        return never<Buffer>();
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
    expect(expandHome("~/code\\x", "/home/ada")).toBe("/home/ada/code\\x");
    expect(expandHome("~\\code\\x", "/home/ada")).toBe("/home/ada/code/x");
    expect(expandHome("~/code", "/")).toBe("//code");
    expect(expandHome("/srv/~/x", "/home/ada")).toBe("/srv/~/x");
  });

  test("both home shorthands follow the separator of a Windows home", () => {
    const home = "C:\\Users\\Ada";
    expect(expandHome("~", home)).toBe(home);
    expect(expandHome("~/code/x", home)).toBe(home + "\\code\\x");
    expect(expandHome("~\\code/x", home)).toBe(home + "\\code\\x");
    expect(expandHome("~\\", home)).toBe(home + "\\");
    expect(expandHome("~\\code\\x", "d:/")).toBe("d:/code/x");
    expect(expandHome("~/code", "D:\\")).toBe("D:\\code");
    expect(expandHome("d:/Code\\x", home)).toBe("d:/Code\\x");
  });

  test("a Windows folder check compares whole names across path spellings", () => {
    expect(isInside("c:/DATA/", "C:\\Data")).toBe(true);
    expect(isInside("\\\\?\\c:\\DATA\\x", "C:/Data")).toBe(true);
    expect(isInside("C:\\Database", "c:/data")).toBe(false);
    expect(isInside("D:/Data/x", "c:/data")).toBe(false);
    expect(isInside("C:/Data/x", "/")).toBe(false);
  });

  test("a path is inside a folder when it is the folder or below it", () => {
    expect(isInside("/home/ada/.whaleshark", "/home/ada/.whaleshark")).toBe(true);
    expect(isInside("/home/ada/.whaleshark/x", "/home/ada/.whaleshark")).toBe(true);
    expect(isInside("/home/ada/.whaleshark2", "/home/ada/.whaleshark")).toBe(false);
    expect(isInside("/home/ada", "/home/ada/.whaleshark")).toBe(false);
    expect(isInside("/anything", "/")).toBe(true);
  });
});

interface HeldCall {
  name: string;
  path: string;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
}

function heldReader() {
  const calls: HeldCall[] = [];
  let closes = 0;
  const hold = <T>(name: string, path: FsPath) =>
    new Promise<T>((resolve, reject) => {
      calls.push({ name, path: text(path), resolve: resolve as (value: unknown) => void, reject });
    });
  const reader: FolderReader = {
    realPath: (path) => hold<Buffer>("realPath", path),
    type: (path) => hold<Exclude<EntryType, "unknown">>("type", path),
    canList: (path) => hold<boolean>("canList", path),
    exists: (path) => hold<boolean>("exists", path),
    entries: (path) => ({
      [Symbol.asyncIterator]: () => ({
        next: () => hold<IteratorResult<RawEntry>>("next", path),
        return: () => {
          closes++;
          return Promise.resolve({ done: true as const, value: undefined });
        },
      }),
    }),
  };
  return { reader, calls, closes: () => closes };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("listings at a time", () => {
  function setup() {
    const clock = new FakeClock();
    const held = heldReader();
    const folders = new Folders({
      reader: held.reader,
      home: "/home/ada",
      dataDir: "/home/ada/.whaleshark",
      projectAt: () => undefined,
      clock,
    });
    return { clock, folders, ...held };
  }

  test("20 listings start 8 readers, and the rest start as those finish, in order", async () => {
    const { folders, calls, clock } = setup();
    expect(maxRunningListings).toBe(8);
    const outcomes: unknown[] = [];
    for (let index = 0; index < 20; index++) {
      folders.list({ path: `/q/${index}` }).then(
        (result) => outcomes.push(result.path),
        (error: unknown) => outcomes.push((error as MethodError).code),
      );
    }
    await settle();
    expect(calls.map((call) => call.path)).toEqual(
      Array.from({ length: 8 }, (_, index) => `/q/${index}`),
    );
    expect(folders.running).toBe(8);
    expect(folders.waiting).toBe(12);

    calls[3]?.reject(failure("ENOENT"));
    calls[0]?.reject(failure("ENOENT"));
    await settle();
    expect(calls.slice(8).map((call) => call.path)).toEqual(["/q/8", "/q/9"]);
    expect(outcomes).toEqual(["not_found", "not_found"]);

    clock.advance(listTimeoutMs);
    await settle();
    expect(outcomes.slice(2)).toEqual(Array.from({ length: 18 }, () => "timed_out"));
    expect(folders.waiting).toBe(0);
    expect(folders.running).toBe(8);
    for (const call of calls) call.reject(failure("ENOENT"));
    await settle();
    expect(calls).toHaveLength(10);
    expect(folders.running).toBe(0);
  });

  test("the checks of an add count towards the 8, and have the same time limit", async () => {
    const { folders, calls, clock } = setup();
    const outcomes: unknown[] = [];
    for (let index = 0; index < 8; index++)
      void folders.list({ path: `/q/${index}` }).catch(() => {});
    folders.checkProjectFolder("/srv/api").then(
      () => outcomes.push("added"),
      (error: unknown) => outcomes.push((error as MethodError).message),
    );
    await settle();
    expect(calls).toHaveLength(8);
    expect(folders.waiting).toBe(1);
    clock.advance(listTimeoutMs);
    await settle();
    expect(outcomes).toEqual(["Checking /srv/api took more than 10 seconds"]);
    expect(calls).toHaveLength(8);
  });

  test("after timed_out a listing makes no further call, and closes the folder it had open", async () => {
    const { folders, calls, clock, closes } = setup();
    const listing = folders.list({ path: "/srv/big" }).catch((error: unknown) => error);
    await settle();
    calls[0]?.resolve(Buffer.from("/srv/big"));
    await settle();
    calls[1]?.resolve(Buffer.from("/home/ada"));
    await settle();
    expect(calls.map((call) => call.name)).toEqual(["realPath", "realPath", "next"]);
    clock.advance(listTimeoutMs);
    expect(((await listing) as MethodError).code).toBe("timed_out");
    calls[2]?.resolve({ done: false, value: { name: bytes("a"), type: "folder" } });
    await settle();
    expect(calls).toHaveLength(3);
    expect(closes()).toBe(1);
    expect(folders.running).toBe(0);
  });

  test("after timed_out a listing that waited on its first call starts no other", async () => {
    const { folders, calls, clock, closes } = setup();
    const listing = folders.list({ path: "/srv/slow" }).catch((error: unknown) => error);
    await settle();
    clock.advance(listTimeoutMs);
    expect(((await listing) as MethodError).code).toBe("timed_out");
    calls[0]?.resolve(Buffer.from("/srv/slow"));
    await settle();
    expect(calls.map((call) => call.name)).toEqual(["realPath"]);
    expect(closes()).toBe(0);
    expect(folders.running).toBe(0);
  });
});

test.each([
  ["linux", "D:\\Code", "POSIX"],
  ["darwin", "d:/Code", "POSIX"],
  ["win32", "/srv/code", "Windows drive"],
  ["win32", "//server/share", "Windows drive"],
  ["win32", "/\\server\\share", "Windows drive"],
] as const)("folder requests on %s reject %s before reading it", async (platform, path, form) => {
  const reader = new FakeReader(folder());
  const reads: FsPath[] = [];
  reader.realPath = async (value) => {
    reads.push(value);
    return bytes(text(value));
  };
  const folders = new Folders({
    platform,
    reader,
    home: platform === "win32" ? "C:\\Users\\Ada" : "/home/ada",
    dataDir: platform === "win32" ? "C:\\Data" : "/data",
    projectAt: () => undefined,
  });
  for (const request of [
    () => folders.list({ path }),
    () => folders.checkProjectFolder(path),
    () => folders.checkNamedFolder(path),
    () => folders.make("api", path),
    () => folders.freeName("api", path),
    () => folders.destination("api", path),
    () => folders.checkCloneParent(path, "api", "temp"),
  ]) {
    await expect(request()).rejects.toMatchObject({
      code: errorCode.invalidParams,
      message: expect.stringContaining(form),
    });
  }
  expect(reads).toEqual([]);
});

test("a Windows host expands home and reads drive paths without changing the request spelling", async () => {
  const reader = new FakeReader(folder());
  reader.resolve = (path) => ({ real: path, node: folder() });
  const folders = new Folders({
    platform: "win32",
    reader,
    home: "C:\\Users\\Ada",
    dataDir: "D:\\Data",
    projectAt: () => undefined,
  });
  expect(await folders.checkProjectFolder("c:/Code")).toBe("c:/Code");
  expect(await folders.checkProjectFolder("~\\Code")).toBe("C:\\Users\\Ada\\Code");
  await expect(folders.checkProjectFolder("d:/data/logs")).rejects.toMatchObject({
    code: errorCode.notAllowed,
  });
});
