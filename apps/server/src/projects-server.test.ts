import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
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
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vite-plus/test";
import { latestVersion, migrations } from "./migrations.ts";
import { entityData, startSession, turn, waitForState } from "./test-session-server.ts";
import {
  connectProtocolClient,
  killStartedServers,
  RawClient,
  removeIsolatedEnvironment,
  startServer,
  startTestServer,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "./test-support.ts";

vi.setConfig({ testTimeout: 30_000 });

afterAll(removeIsolatedEnvironment);

const isRoot = process.getuid?.() === 0;

let root: string;
let removeRoot: () => Promise<void>;
let home: string;
let dataDir: string;
let socketPath: string;
let work: string;
const locked: string[] = [];
const clients: ProtocolClient[] = [];

function useFolders(scope: "each" | "all"): void {
  const setUp = async () => {
    ({ path: root, remove: removeRoot } = await temporaryFolder());
    root = realpathSync(root);
    home = join(root, "home");
    mkdirSync(home, { mode: 0o700 });
    dataDir = join(home, ".whaleshark");
    socketPath = join(dataDir, "server.sock");
    work = join(root, "work");
    mkdirSync(work);
  };
  const tearDown = async () => {
    for (const client of clients.splice(0)) client.close();
    killStartedServers();
    for (const path of locked.splice(0)) chmodSync(path, 0o700);
    await removeRoot();
  };
  if (scope === "all") {
    beforeAll(setUp);
    afterAll(tearDown);
  } else {
    beforeEach(setUp);
    afterEach(tearDown);
  }
}

function lock(path: string): void {
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o000);
  locked.push(path);
}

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

function resultOf(message: Message): Record<string, unknown> {
  if (message.type !== "reply" || message.result === undefined) {
    throw new Error(`Expected a reply with a result, not ${JSON.stringify(message)}`);
  }
  return message.result;
}

describe("on one server", () => {
  useFolders("all");

  let server: ServerProcess;
  let client: ProtocolClient;

  beforeAll(async () => {
    server = await start();
    client = await connect();
  });

  const projectCount = async () =>
    (await client.client.call("directory.subscribe", {})).entities.filter(
      (entity) => entity.kind === "project",
    ).length;

  test.skipIf(isRoot)(
    "folders.list lists exactly the folders the protocol says, with hidden ones when asked",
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
    "folders.list resolves each spelling of a path to its real path, and refuses what it cannot list",
    async () => {
      mkdirSync(join(home, "projects", "x"), { recursive: true });
      mkdirSync(join(home, "Docs"));
      symlinkSync(join(home, "projects"), join(work, "to-projects"));
      writeFileSync(join(work, "file"), "");
      lock(join(work, "closed"));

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

  test("projects.add adds a folder by its real path, and a subscriber on the same connection gets the change before the reply", async () => {
    const folder = join(work, "api");
    mkdirSync(folder);
    const raw = await rawClient();
    const subscribed = await raw.call(1, "directory.subscribe", {});
    const seq = Number(resultOf(subscribed).seq);

    const reply = await raw.call(2, "projects.add", { path: `${work}/./api/` });
    const project = resultOf(reply).project as Project;
    expect(project).toEqual({
      id: expect.any(String) as string,
      name: "api",
      path: folder,
      trust: "ask",
      sharedKey: "folder:api",
    });
    const change = raw.messages.findIndex(
      (message) => message.type === "event" && message.name === "directory.changed",
    );
    expect(change).toBeGreaterThan(-1);
    expect(change).toBeLessThan(raw.messages.indexOf(reply));
    expect(raw.messages[change]).toEqual({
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
    raw.destroy();
  });

  test.skipIf(isRoot)(
    "projects.add refuses another spelling, a link to it, a missing folder, a file, a locked folder and the data folder",
    async () => {
      const dir = join(work, "refusals");
      const folder = join(dir, "api");
      mkdirSync(join(folder, "src"), { recursive: true });
      symlinkSync(folder, join(dir, "to-api"));
      writeFileSync(join(dir, "notes.txt"), "");
      lock(join(dir, "locked"));
      const before = await projectCount();
      await add(client, folder);

      for (const path of [folder, `${folder}/src/..`, `${dir}//api`, join(dir, "to-api")]) {
        expect(await refusal(add(client, path)), path).toEqual({
          code: "already_added",
          message: `${folder} is already added, as api`,
        });
      }
      expect(await refusal(add(client, join(dir, "gone")))).toEqual({
        code: "not_found",
        message: `The folder ${join(dir, "gone")} does not exist`,
      });
      expect(await refusal(add(client, join(dir, "notes.txt")))).toEqual({
        code: "not_a_folder",
        message: `${join(dir, "notes.txt")} is not a folder`,
      });
      expect(await refusal(add(client, join(dir, "locked")))).toEqual({
        code: "permission_denied",
        message: `You cannot list the folder ${join(dir, "locked")}`,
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
          message: `${real} is the server's data folder, or inside it, so it cannot be added`,
        });
      }
      for (const path of ["projects", "~other/x", `/${"a".repeat(4999)}`, "/a\u0000b"]) {
        expect((await refusal(add(client, path))).code, path).toBe("invalid_params");
      }
      expect(await projectCount()).toBe(before + 1);
    },
  );

  test("projects.add makes a link, the home folder, nested folders, the root and a shared name each a project of their own", async () => {
    const dir = join(work, "own");
    mkdirSync(join(dir, "code", "app"), { recursive: true });
    mkdirSync(join(dir, "other", "api"), { recursive: true });
    mkdirSync(join(dir, "api"));
    symlinkSync(join(dir, "code"), join(dir, "to-code"));

    expect(await add(client, join(dir, "to-code"))).toMatchObject({
      name: "code",
      path: join(dir, "code"),
    });
    expect(await add(client, join(dir, "code", "app"))).toMatchObject({ name: "app" });
    expect(await add(client, "~")).toMatchObject({ name: "home", path: home });
    expect(await add(client, join(dir, "api"))).toMatchObject({ name: "api" });
    expect(await add(client, join(dir, "other", "api"))).toMatchObject({
      name: "api",
      path: join(dir, "other", "api"),
    });
    expect(await add(client, "/")).toMatchObject({ name: "/", path: "/" });
    expect(await add(client, join(dir, "other"))).toMatchObject({ name: "other" });
  });

  test("two adds of the same folder sent at once give one project and one already_added", async () => {
    const folder = join(work, "twice");
    mkdirSync(folder);
    const before = await projectCount();
    const results = await Promise.allSettled([add(client, folder), add(client, `${work}/./twice`)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(await refusal(Promise.reject(rejected?.reason))).toMatchObject({
      code: "already_added",
    });
    expect(await projectCount()).toBe(before + 1);
  });

  test("projects.rename reaches subscribers as a change with the whole entity, the same name sends nothing, and invalid names and an unknown id are refused", async () => {
    const folder = join(work, "renamed");
    mkdirSync(folder);
    const project = await add(client, folder);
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
          data: { name: "Payments", path: folder, trust: "ask" },
        },
      ],
    });
    await server.waitForLog(new RegExp(`^Renamed the project ${project.id}$`, "m"));

    expect(
      await client.client.call("projects.rename", { id: project.id, name: "Payments" }),
    ).toEqual(renamed);
    for (const name of ["", "   ", "n".repeat(101), "Pay\nments"]) {
      expect(
        (await refusal(client.client.call("projects.rename", { id: project.id, name }))).code,
        JSON.stringify(name),
      ).toBe("invalid_params");
    }
    expect(
      await refusal(client.client.call("projects.rename", { id: "nobody", name: "x" })),
    ).toEqual({ code: "not_found", message: 'No folder has the id "nobody"' });
    await watcher.client.call("ping");
    expect(watcher.events).toHaveLength(1);
    const after = await client.client.call("directory.subscribe", {});
    expect(after.seq).toBe(seq + 1);
  });
});

describe("on a server of its own", () => {
  useFolders("each");

  test("a live folder archive survives a restart and keeps sessions, files and scheduled work", async () => {
    const server = await start("sessions");
    const desktop = await connect();
    const phone = await connect();
    const { id } = await add(desktop, work);
    writeFileSync(join(work, "notes"), "Keep me");
    const pins = {
      name: "sidebar.pinnedFolders",
      value: ["project:other", "project:" + id],
      stamp: { at: Date.now(), count: 0, by: "desktop" },
    };
    expect(await desktop.client.call("savedSettings.put", { settings: [pins] })).toEqual({
      refused: [],
    });
    await desktop.client.call("projects.setTrust", { project: id, trust: "trusted" });
    await desktop.client.call("projects.setVariables", {
      project: id,
      env: [{ name: "TEAM", value: "blue" }],
    });
    await desktop.client.call("projects.setChoices", {
      project: id,
      icon: "logo.png",
      startMode: "ask",
      commands: [{ name: "Test", line: "make test" }],
    });
    const session = await startSession(desktop, "fake", id);
    const { schedule } = await desktop.client.call("schedules.create", {
      name: "Read notes",
      enabled: true,
      trigger: { kind: "time", time: { kind: "every", minutes: 60 } },
      prompt: "default",
      target: { kind: "new", project: id, agent: "fake" },
    });
    const original = await entityData(phone, "project", id);
    const archived = { ...original, archived: true };
    const archive = () => desktop.client.call("projects.setArchived", { id, archived: true });
    expect(await archive()).toEqual({ project: { id, ...archived } });
    const changed = await phone.waitForEvent(
      (event) =>
        event.name === "directory.changed" && event.data.entities.some((row) => row.id === id),
    );
    expect(changed.data).toMatchObject({ entities: [{ kind: "project", id, data: archived }] });
    expect(await archive()).toEqual({ project: { id, ...archived } });
    await phone.client.call("ping");
    expect(
      phone.events.filter(
        (event) =>
          event.name === "directory.changed" && event.data.entities.some((row) => row.id === id),
      ),
    ).toHaveLength(1);
    expect(await turn(phone, session, "default")).toBe("done");
    await phone.client.call("schedules.runNow", { id: schedule.id });
    const started = await phone.waitForChange(() =>
      phone.events
        .flatMap((event) => (event.name === "directory.changed" ? event.data.entities : []))
        .find((row) => row.kind === "session" && row.data.schedule === schedule.id),
    );
    expect(started.data).toMatchObject({ project: id });
    await waitForState(phone, started.id, "done");
    await stop(server);

    await start("sessions");
    const again = await connect();
    expect(await entityData(again, "project", id)).toEqual(archived);
    expect(await entityData(again, "session", session)).toMatchObject({
      project: id,
      state: "done",
    });
    const restore = () => again.client.call("projects.setArchived", { id, archived: false });
    expect(await restore()).toEqual({ project: { id, ...original } });
    expect(await restore()).toEqual({ project: { id, ...original } });
    expect(await entityData(again, "project", id)).toEqual(original);
    const { settings } = await again.client.call("savedSettings.subscribe", {});
    expect(settings).toContainEqual(pins);
    expect(readFileSync(join(work, "notes"), "utf8")).toBe("Keep me");
  });

  test("the archive rejects unknown, removed and private folders", async () => {
    await start("sessions");
    const client = await connect();
    const { id } = await add(client, work);
    await client.client.call("projects.remove", { id });
    const { session } = await client.client.call("sessions.start", {
      project: "no-folder",
      agent: "fake",
    });
    const request = (id: string) =>
      refusal(client.client.call("projects.setArchived", { id, archived: true }));
    expect((await request("unknown")).code).toBe("not_found");
    expect((await request(id)).code).toBe("not_found");
    expect((await request(session.data.project)).code).toBe("not_allowed");
  });

  test("a restart puts every project in the new snapshot, after the machine, with the same ids, names and paths", async () => {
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
      "mcp",
      "favorites",
      "project",
      "project",
      "project",
    ]);
    expect(entities.slice(4).map((entity) => ({ id: entity.id, ...entity.data }))).toEqual(added);
  });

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
