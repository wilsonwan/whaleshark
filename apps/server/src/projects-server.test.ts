import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  encodeMessage,
  type FoldersListResult,
  type Message,
  type MethodName,
  type Params,
  type Project,
} from "@whaleshark/protocol";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { fewProjects } from "./test-setups.ts";
import { maxRunningListings } from "./folders.ts";
import {
  concatBytes,
  connectProtocolClient,
  killStartedServers,
  RawClient,
  removeIsolatedEnvironment,
  residentBytes,
  startServer,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

// Each test starts a real server process, which can be slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

afterAll(removeIsolatedEnvironment);

const isRoot = process.getuid?.() === 0;

/**
 * The most the server's resident memory may grow while 500 listings of a folder of 20,000 folders
 * are sent at once. With 8 at a time it grew by 171 to 180 MiB; with no limit it grew by 1,935 MiB,
 * and no listing finished within its 10 seconds.
 */
const manyListingsMemoryBound = 512 * 1024 * 1024;

let root: string;
let removeRoot: () => Promise<void>;
/** The server's home folder, given through HOME. */
let home: string;
/** The data folder, inside the home folder as the default one is. */
let dataDir: string;
let socketPath: string;
/** A folder each test builds its folders in. */
let work: string;
/** Folders a test set to mode 000, to open again before the cleanup. */
const locked: string[] = [];
const clients: ProtocolClient[] = [];

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  root = realpathSync(root);
  home = join(root, "home");
  mkdirSync(home, { mode: 0o700 });
  dataDir = join(home, ".whaleshark");
  socketPath = join(dataDir, "server.sock");
  work = join(root, "work");
  mkdirSync(work);
});

afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  killStartedServers();
  for (const path of locked.splice(0)) chmodSync(path, 0o700);
  await removeRoot();
});

function lock(path: string): void {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o000);
  locked.push(path);
}

/** Starts the real server on the test's data folder and home folder, and waits until it listens. */
async function start(setup?: string): Promise<ServerProcess> {
  const args = ["run", "--data-dir", dataDir];
  const options = { env: { HOME: home } };
  const server = setup ? startTestServer(setup, args, options) : startServer(args, options);
  await server.waitForLog(/^Listening on /m);
  return server;
}

async function stop(server: ServerProcess): Promise<void> {
  server.child.kill("SIGTERM");
  const { code } = await withTimeout(server.exited, 10_000, "the server to exit");
  expect(code).toBe(0);
}

async function connect(): Promise<ProtocolClient> {
  const client = await connectProtocolClient(socketPath);
  clients.push(client);
  return client;
}

/** The error a call failed with, as its code and message. */
async function refusal(promise: Promise<unknown>): Promise<{ code: string; message: string }> {
  const error = await promise.then(
    () => undefined,
    (error: unknown) => error,
  );
  const failure = (error as { failure?: { kind: string; code: string; message: string } })?.failure;
  if (failure?.kind !== "error")
    throw new Error(`The call did not fail with an error: ${String(error)}`);
  return { code: failure.code, message: failure.message };
}

async function list(client: ProtocolClient, params: Params<"folders.list">) {
  return client.client.call("folders.list", params);
}

async function add(client: ProtocolClient, path: string): Promise<Project> {
  return (await client.client.call("projects.add", { path })).project;
}

const names = (listing: FoldersListResult) => listing.entries.map((entry) => entry.name);

describe("folders.list", () => {
  test.skipIf(isRoot)(
    "lists exactly the folders the protocol says, with hidden ones when asked",
    async () => {
      const base = join(work, "base");
      mkdirSync(base);
      mkdirSync(join(base, "a"));
      mkdirSync(join(base, "B"));
      mkdirSync(join(base, ".c"));
      writeFileSync(join(base, "d"), "a file");
      symlinkSync("a", join(base, "link-a"));
      symlinkSync("nowhere", join(base, "broken"));
      symlinkSync("d", join(base, "link-d"));
      symlinkSync("loop2", join(base, "loop1"));
      symlinkSync("loop1", join(base, "loop2"));
      mkdirSync(join(base, "repo", ".git"), { recursive: true });
      mkdirSync(join(base, "worktree"));
      writeFileSync(join(base, "worktree", ".git"), "gitdir: elsewhere");
      mkdirSync(Buffer.concat([Buffer.from(`${base}/`), Buffer.from([0x6e, 0xff, 0xfe])]));
      lock(join(base, "locked"));
      await start();
      const client = await connect();

      const plain = { git: false, link: false, readable: true };
      const listing = await list(client, { path: base });
      expect(listing).toEqual({
        path: base,
        parent: work,
        home,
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
      expect(await list(client, { path: base, hidden: false })).toEqual(listing);
      const hidden = await list(client, { path: base, hidden: true });
      expect(hidden.entries).toEqual([{ name: ".c", ...plain }, ...listing.entries]);

      // A link to a folder lists its target, by its real path.
      expect(await list(client, { path: join(base, "link-a") })).toMatchObject({
        path: join(base, "a"),
        parent: base,
        entries: [],
      });
      expect(await refusal(list(client, { path: join(base, "locked") }))).toEqual({
        code: "permission_denied",
        message: `You cannot list the folder ${join(base, "locked")}`,
      });
    },
  );

  test.skipIf(isRoot)(
    "resolves each spelling of a path to its real path, and refuses what it cannot list",
    async () => {
      mkdirSync(join(home, "projects", "x"), { recursive: true });
      mkdirSync(join(home, "Docs"));
      symlinkSync(join(home, "projects"), join(work, "to-projects"));
      writeFileSync(join(work, "file"), "");
      lock(join(work, "closed"));
      await start();
      const client = await connect();

      const atHome = await list(client, {});
      expect(atHome).toEqual({
        path: home,
        parent: root,
        home,
        entries: [
          { name: "Docs", git: false, link: false, readable: true },
          { name: "projects", git: false, link: false, readable: true },
        ],
        truncated: false,
      });
      expect(await list(client, { path: "~" })).toEqual(atHome);
      // The data folder is hidden, and listed only when hidden folders are asked for.
      expect(names(await list(client, { hidden: true }))).toEqual([
        ".whaleshark",
        "Docs",
        "projects",
      ]);

      const projects = join(home, "projects");
      for (const path of [
        "~/projects",
        "~/projects/../projects/",
        `${home}//projects/.`,
        join(work, "to-projects"),
      ]) {
        expect(await list(client, { path }), path).toMatchObject({
          path: projects,
          parent: home,
          home,
          entries: [{ name: "x" }],
        });
      }
      expect(await list(client, { path: "~/projects/x" })).toMatchObject({
        path: join(projects, "x"),
        parent: projects,
        entries: [],
      });
      const top = await list(client, { path: "/" });
      expect(top.path).toBe("/");
      expect(top.parent).toBeNull();
      expect(top.home).toBe(home);

      expect(await refusal(list(client, { path: join(work, "gone") }))).toEqual({
        code: "not_found",
        message: `The folder ${join(work, "gone")} does not exist`,
      });
      expect(await refusal(list(client, { path: join(work, "file") }))).toEqual({
        code: "not_a_folder",
        message: `${join(work, "file")} is not a folder`,
      });
      expect(await refusal(list(client, { path: join(work, "closed") }))).toMatchObject({
        code: "permission_denied",
      });
      for (const path of ["projects", "~other/x", `/${"a".repeat(4999)}`]) {
        expect((await refusal(list(client, { path }))).code, path).toBe("invalid_params");
      }
    },
  );

  test("a folder removed between two listings gives not_found the second time", async () => {
    const gone = join(work, "gone");
    mkdirSync(gone);
    await start();
    const client = await connect();
    expect((await list(client, { path: gone })).path).toBe(gone);
    rmdirSync(gone);
    expect((await refusal(list(client, { path: gone }))).code).toBe("not_found");
  });

  test("a folder of 2,500 folders gives the first 2,000 and is truncated", async () => {
    const big = join(work, "big");
    mkdirSync(big);
    for (let index = 0; index < 2500; index++) {
      mkdirSync(join(big, String(index).padStart(4, "0")));
    }
    const server = await start();
    const client = await connect();
    const listing = await list(client, { path: big });
    expect(listing.truncated).toBe(true);
    expect(names(listing)).toEqual(
      Array.from({ length: 2000 }, (_, index) => String(index).padStart(4, "0")),
    );
    // The server does not log listings.
    expect(server.stderr()).not.toMatch(/folders\.list|Listing|big/);
  });
});

/** A client that speaks the protocol by hand and records every message in the order it came. */
async function rawClient(): Promise<
  RawClient & { call: (id: number, method: MethodName, params: unknown) => Promise<Message> }
> {
  const client = await RawClient.connect(socketPath);
  client.hello();
  return Object.assign(client, {
    call(id: number, method: MethodName, params: unknown) {
      client.write(encodeMessage({ type: "request", id, method, params }));
      return client.reply(id);
    },
  });
}

/** The result of a reply. */
function resultOf(message: Message): Record<string, unknown> {
  if (message.type !== "reply" || message.result === undefined) {
    throw new Error(`Expected a reply with a result, not ${JSON.stringify(message)}`);
  }
  return message.result;
}

describe("projects.add", () => {
  test("adds a folder by its real path, and a subscriber on the same connection gets the change before the reply", async () => {
    const folder = join(work, "api");
    mkdirSync(folder);
    const server = await start();
    const client = await rawClient();
    const subscribed = await client.call(1, "directory.subscribe", {});
    const seq = Number(resultOf(subscribed).seq);

    const reply = await client.call(2, "projects.add", { path: `${work}/./api/` });
    const project = resultOf(reply).project as Project;
    expect(project).toEqual({
      id: expect.any(String) as string,
      name: "api",
      path: folder,
      trust: "ask",
    });
    const change = client.messages.findIndex(
      (message) => message.type === "event" && message.name === "directory.changed",
    );
    expect(change).toBeGreaterThan(-1);
    expect(change).toBeLessThan(client.messages.indexOf(reply));
    expect(client.messages[change]).toEqual({
      type: "event",
      name: "directory.changed",
      data: {
        epoch: expect.any(String) as string,
        previous: seq,
        seq: seq + 1,
        entities: [
          {
            kind: "project",
            id: project.id,
            seq: seq + 1,
            data: { name: "api", path: folder, trust: "ask" },
          },
        ],
      },
    });
    await server.waitForLog(new RegExp(`^Added the project ${project.id} at "${folder}"$`, "m"));
    client.destroy();
  });

  test.skipIf(isRoot)(
    "refuses another spelling, a link to it, a missing folder, a file, a locked folder and the data folder",
    async () => {
      const folder = join(work, "api");
      mkdirSync(join(folder, "src"), { recursive: true });
      symlinkSync(folder, join(work, "to-api"));
      writeFileSync(join(work, "notes.txt"), "");
      lock(join(work, "locked"));
      await start();
      const client = await connect();
      await add(client, folder);

      for (const path of [folder, `${folder}/src/..`, `${work}//api`, join(work, "to-api")]) {
        expect(await refusal(add(client, path)), path).toEqual({
          code: "already_added",
          message: `${folder} is already the project api`,
        });
      }
      expect(await refusal(add(client, join(work, "gone")))).toEqual({
        code: "not_found",
        message: `The folder ${join(work, "gone")} does not exist`,
      });
      expect(await refusal(add(client, join(work, "notes.txt")))).toEqual({
        code: "not_a_folder",
        message: `${join(work, "notes.txt")} is not a folder`,
      });
      expect(await refusal(add(client, join(work, "locked")))).toEqual({
        code: "permission_denied",
        message: `You cannot list the folder ${join(work, "locked")}`,
      });
      mkdirSync(join(dataDir, "inside"));
      for (const [path, real] of [
        ["~/.whaleshark", dataDir],
        [dataDir, dataDir],
        ["~/.whaleshark/inside/..", dataDir],
        ["~/.whaleshark/inside", join(dataDir, "inside")],
      ] as const) {
        expect(await refusal(add(client, path)), path).toEqual({
          code: "not_allowed",
          message: `${real} is the server's data folder, or inside it, so it cannot be a project`,
        });
      }
      for (const path of ["projects", "~other/x", `/${"a".repeat(4999)}`, "/a\u0000b"]) {
        expect((await refusal(add(client, path))).code, path).toBe("invalid_params");
      }
      const { entities } = await client.client.call("directory.subscribe", {});
      expect(entities.filter((entity) => entity.kind === "project")).toHaveLength(1);
    },
  );

  test("a link, the home folder, nested folders, the root and a shared name are each a project of their own", async () => {
    mkdirSync(join(work, "code", "app"), { recursive: true });
    mkdirSync(join(work, "other", "api"), { recursive: true });
    mkdirSync(join(work, "api"));
    symlinkSync(join(work, "code"), join(work, "to-code"));
    await start();
    const client = await connect();

    expect(await add(client, join(work, "to-code"))).toMatchObject({
      name: "code",
      path: join(work, "code"),
    });
    expect(await add(client, join(work, "code", "app"))).toMatchObject({ name: "app" });
    expect(await add(client, "~")).toMatchObject({ name: "home", path: home });
    expect(await add(client, join(work, "api"))).toMatchObject({ name: "api" });
    expect(await add(client, join(work, "other", "api"))).toMatchObject({
      name: "api",
      path: join(work, "other", "api"),
    });
    expect(await add(client, "/")).toMatchObject({ name: "/", path: "/" });
    // A folder that holds a project, added after it.
    expect(await add(client, join(work, "other"))).toMatchObject({ name: "other" });
  });

  test("two adds of the same folder sent at once give one project and one already_added", async () => {
    mkdirSync(join(work, "api"));
    await start();
    const client = await connect();
    const results = await Promise.allSettled([
      add(client, join(work, "api")),
      add(client, `${work}/./api`),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(await refusal(Promise.reject(rejected?.reason))).toMatchObject({
      code: "already_added",
    });
    const { entities } = await client.client.call("directory.subscribe", {});
    expect(entities.filter((entity) => entity.kind === "project")).toHaveLength(1);
  });

  test("after an add, a listing marks the folder's entry and the folder itself", async () => {
    mkdirSync(join(work, "api"));
    mkdirSync(join(work, "web"));
    symlinkSync("api", join(work, "to-api"));
    await start();
    const client = await connect();
    const project = await add(client, join(work, "api"));
    expect((await list(client, { path: work })).entries).toEqual([
      { name: "api", git: false, link: false, readable: true, project: project.id },
      { name: "to-api", git: false, link: true, readable: true, project: project.id },
      { name: "web", git: false, link: false, readable: true },
    ]);
    expect(await list(client, { path: join(work, "api") })).toMatchObject({ project: project.id });
    expect((await list(client, { path: work })).project).toBeUndefined();
  });

  test("a server started with a smaller limit refuses the add past it with too_many_projects", async () => {
    await start("few-projects");
    const client = await connect();
    for (let index = 0; index < fewProjects; index++) {
      mkdirSync(join(work, `p${index}`));
      await add(client, join(work, `p${index}`));
    }
    mkdirSync(join(work, "one-more"));
    expect(await refusal(add(client, join(work, "one-more")))).toEqual({
      code: "too_many_projects",
      message: `The server already holds ${fewProjects} projects, its most, so ${join(work, "one-more")} cannot be added`,
    });
  });
});

describe("projects.rename", () => {
  test("reaches subscribers as a change with the whole entity, and the same name sends nothing", async () => {
    mkdirSync(join(work, "api"));
    const server = await start();
    const client = await connect();
    const project = await add(client, join(work, "api"));
    const watcher = await connect();
    const { seq } = await watcher.client.call("directory.subscribe", {});

    const renamed = await client.client.call("projects.rename", {
      id: project.id,
      name: "  Payments  ",
    });
    expect(renamed).toEqual({ project: { ...project, name: "Payments" } });
    const event = await watcher.waitForEvent((event) => event.name === "directory.changed");
    expect(event.data).toMatchObject({
      previous: seq,
      seq: seq + 1,
      entities: [
        {
          kind: "project",
          id: project.id,
          seq: seq + 1,
          data: { name: "Payments", path: join(work, "api"), trust: "ask" },
        },
      ],
    });
    await server.waitForLog(new RegExp(`^Renamed the project ${project.id}$`, "m"));

    expect(
      await client.client.call("projects.rename", { id: project.id, name: "Payments" }),
    ).toEqual(renamed);
    // A ping after the rename is answered after any event the rename would have sent.
    await watcher.client.call("ping");
    expect(watcher.events).toHaveLength(1);
    const after = await client.client.call("directory.subscribe", {});
    expect(after.seq).toBe(seq + 1);
  });

  test("invalid names and an unknown id are refused", async () => {
    mkdirSync(join(work, "api"));
    await start();
    const client = await connect();
    const project = await add(client, join(work, "api"));
    for (const name of ["", "   ", "n".repeat(101), "Pay\nments"]) {
      expect(
        (await refusal(client.client.call("projects.rename", { id: project.id, name }))).code,
        JSON.stringify(name),
      ).toBe("invalid_params");
    }
    expect(
      await refusal(client.client.call("projects.rename", { id: "nobody", name: "x" })),
    ).toEqual({ code: "not_found", message: 'No project has the id "nobody"' });
  });
});

describe("a restart", () => {
  test("puts every project in the new snapshot, after the machine, with the same ids, names and paths", async () => {
    for (const name of ["api", "web", "docs"]) mkdirSync(join(work, name));
    const first = await start();
    const client = await connect();
    const added = [];
    for (const name of ["api", "web", "docs"]) added.push(await add(client, join(work, name)));
    added[1] = (
      await client.client.call("projects.rename", { id: added[1]?.id ?? "", name: "Payments" })
    ).project;
    await stop(first);

    await start();
    const again = await connect();
    const { reset, entities } = await again.client.call("directory.subscribe", {});
    expect(reset).toBe(true);
    expect(entities.map((entity) => entity.kind)).toEqual([
      "machine",
      "settings",
      "project",
      "project",
      "project",
      "mcp",
    ]);
    expect(entities.slice(2, 5).map((entity) => ({ id: entity.id, ...entity.data }))).toEqual(
      added,
    );
    // Each is a change with its own seq.
    expect(entities.map((entity) => entity.seq)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("migration 2", () => {
  test("a database at version 1 is backed up and migrated, and a project can then be added", async () => {
    const old = await start("one");
    const dbPath = join(dataDir, "server.db");
    await stop(old);
    const version = (path: string) => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        return db.prepare("PRAGMA user_version").get()?.user_version;
      } finally {
        db.close();
      }
    };
    expect(version(dbPath)).toBe(1);

    const server = await start();
    expect(version(dbPath)).toBe(latestVersion(migrations));
    const backups = readdirSync(join(dataDir, "backups"));
    expect(backups).toEqual([expect.stringMatching(/^server-v1-\d{8}T\d{6}Z\.db$/)]);
    expect(version(join(dataDir, "backups", backups[0] ?? ""))).toBe(1);
    expect(server.stderr()).toContain("Running migration 2: add the projects table");

    mkdirSync(join(work, "api"));
    const client = await connect();
    expect(await add(client, join(work, "api"))).toMatchObject({ name: "api" });
    expect(existsSync(join(work, "api", ".whaleshark"))).toBe(false);
    expect(readdirSync(join(work, "api"))).toEqual([]);
  });
});

describe("control characters", () => {
  test("a folder whose name holds a tab or a line feed, or one inside it, cannot be added, and is still listed and opened", async () => {
    mkdirSync(join(work, "tab\there", "inner"), { recursive: true });
    mkdirSync(join(work, "line\nfeed"));
    await start();
    const client = await connect();
    for (const path of [
      join(work, "tab\there"),
      join(work, "tab\there", "inner"),
      join(work, "line\nfeed"),
    ]) {
      expect(await refusal(add(client, path)), JSON.stringify(path)).toEqual({
        code: "not_allowed",
        message: `The real path of ${path} holds a control character, so it cannot be a project`,
      });
    }
    expect(names(await list(client, { path: work }))).toEqual(["line\nfeed", "tab\there"]);
    expect(await list(client, { path: join(work, "tab\there") })).toMatchObject({
      path: join(work, "tab\there"),
      entries: [{ name: "inner" }],
    });
  });
});

describe("many listings", () => {
  test("500 listings sent at once of a folder of 20,000 folders run 8 at a time, in bounded memory, while another connection is served", async () => {
    const big = join(work, "big");
    mkdirSync(big);
    for (let index = 0; index < 20_000; index++) {
      mkdirSync(join(big, String(index).padStart(5, "0")));
    }
    const server = await start();
    const pid = server.child.pid;
    if (pid === undefined) throw new Error("The server has no pid");
    const other = await connect();
    expect(await other.client.call("ping")).toEqual({});
    const before = residentBytes(pid);

    const client = await RawClient.connect(socketPath);
    client.hello();
    const count = 500;
    client.write(
      concatBytes(
        ...Array.from({ length: count }, (_, index) =>
          encodeMessage({
            type: "request",
            id: index,
            method: "folders.list",
            params: { path: big },
          }),
        ),
      ),
    );
    const replies = () => client.messages.filter((message) => message.type === "reply");
    let peak = before;
    let slowestPing = 0;
    const startedAt = Date.now();
    while (replies().length < count) {
      expect(Date.now() - startedAt).toBeLessThan(120_000);
      const sentAt = Date.now();
      expect(await withTimeout(other.client.call("ping"), 2000, "a ping")).toEqual({});
      slowestPing = Math.max(slowestPing, Date.now() - sentAt);
      peak = Math.max(peak, residentBytes(pid));
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    const outcomes = replies().map((reply) => {
      if (reply.type !== "reply") throw new Error("Not a reply");
      if (reply.error) return reply.error.code;
      const listing = reply.result as FoldersListResult;
      expect(listing.entries).toHaveLength(2000);
      expect(listing.truncated).toBe(true);
      return "listed";
    });
    // Each request got its listing or timed_out, and listings did finish.
    for (const outcome of outcomes) expect(["listed", "timed_out"]).toContain(outcome);
    expect(outcomes).toContain("listed");
    expect(maxRunningListings).toBe(8);
    expect(slowestPing).toBeLessThan(2000);
    expect(peak - before).toBeLessThan(manyListingsMemoryBound);
    client.destroy();
  }, 180_000);
});
