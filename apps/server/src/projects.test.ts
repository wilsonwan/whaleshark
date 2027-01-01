import { mkdtempSync, writeFileSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  encodeMessage,
  maxFrameLength,
  type DirectoryChanged,
  type Entity,
  type ProjectTrust,
} from "@whaleshark/protocol";
import { describe, expect, test, vi } from "vite-plus/test";
import { Directory } from "./directory.ts";
import { MethodError } from "./method-error.ts";
import { privateRoot } from "./private-folders.ts";
import { fallbackProjectName, maxProjects, projectName, Projects } from "./projects.ts";
import { memoryDatabase, setupConnection, setupHandlers } from "./test-connection.ts";

function setup(limit = maxProjects, db = memoryDatabase()) {
  const directory = new Directory();
  const logs: string[] = [];
  const changes: DirectoryChanged[] = [];
  directory.subscribe(undefined, (change) => changes.push(change));
  const defaults = { trust: "ask" as ProjectTrust };
  const projects = new Projects({
    db,
    directory,
    log: (line) => logs.push(line),
    limit,
    defaultTrust: () => defaults.trust,
  });
  return { db, directory, logs, changes, projects, defaults };
}

function refusal(run: () => unknown): { code: string; message: string } {
  try {
    run();
  } catch (error) {
    if (error instanceof MethodError) return { code: error.code, message: error.message };
    throw error;
  }
  throw new Error("It was not refused");
}

describe("a project's name", () => {
  test.each([
    ["/home/ada/code/api", "api"],
    ["/", "/"],
    ["/srv/  spaced  ", "spaced"],
    ["/srv/tab\there", "tab here"],
    ["/srv/line\nfeed", "line feed"],
    ["/srv/\u0001\u0002", fallbackProjectName],
    ["/srv/ ", fallbackProjectName],
    ["/srv/🐋", "🐋"],
  ])("%j is named %j", (path, name) => {
    expect(projectName(path)).toBe(name);
  });

  test("a long name is cut to 100 characters, counted as code points, and trimmed again", () => {
    expect(projectName(`/srv/${"🐋".repeat(150)}`)).toBe("🐋".repeat(100));
    expect(projectName(`/srv/${"a".repeat(99)} b`)).toBe("a".repeat(99));
  });
});

describe("projects", () => {
  test("an add stores the project and puts it in the directory as one change", () => {
    const { db, projects, changes, logs } = setup();
    const project = projects.add("/home/ada/code/api");
    expect(project).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/) as string,
      name: "api",
      path: "/home/ada/code/api",
      trust: "ask",
      env: [],
    });
    expect(db.prepare("SELECT id, name, path, trust, env FROM projects").all()).toEqual([
      { ...project, env: "[]" },
    ]);
    expect(changes).toEqual([
      {
        epoch: expect.any(String) as string,
        previous: 0,
        seq: 1,
        entities: [
          {
            kind: "project",
            id: project.id,
            seq: 1,
            data: { name: "api", path: "/home/ada/code/api", trust: "ask" },
          },
        ],
      },
    ]);
    expect(logs).toEqual([`Added the project ${project.id} at "/home/ada/code/api"`]);
  });

  test("the same path twice is refused, and two projects may share a name", () => {
    const { projects } = setup();
    projects.add("/a/api");
    projects.add("/b/api");
    expect(refusal(() => projects.add("/a/api"))).toEqual({
      code: "already_added",
      message: "/a/api is already added, as api",
    });
    expect(projects.size).toBe(2);
  });

  test("past the limit an add is refused", () => {
    const { projects, directory } = setup(2);
    projects.add("/one");
    projects.add("/two");
    expect(refusal(() => projects.add("/three"))).toMatchObject({ code: "too_many_projects" });
    expect(directory.seq).toBe(2);
  });

  test("only ordinary folders use the limit, including when made from a session", () => {
    const { projects } = setup(2);
    const first = projects.add("/private/a", "ask", "a");
    const next = projects.add("/private/b", "ask", "b");
    projects.add("/one");
    projects.promote(first, "/two");
    expect(projects.add("/private/c", "ask", "c").withoutFolder).toBe(true);
    expect(refusal(() => projects.promote(next, "/three"))).toMatchObject({
      code: "too_many_projects",
    });
    expect(projects.get(next.id)).toEqual(next);
    expect(refusal(() => projects.add("/three"))).toMatchObject({ code: "too_many_projects" });
  });

  test("the production limit is 1,000", () => {
    expect(maxProjects).toBe(1000);
  });

  test("a rename changes the name as one change with the whole entity, and the same name changes nothing", () => {
    const { projects, changes, logs } = setup();
    const project = projects.add("/code/api");
    expect(projects.rename(project.id, "Payments")).toEqual({ ...project, name: "Payments" });
    expect(changes.at(-1)?.entities).toEqual([
      {
        kind: "project",
        id: project.id,
        seq: 2,
        data: { name: "Payments", path: "/code/api", trust: "ask" },
      },
    ]);
    expect(projects.rename(project.id, "Payments")).toEqual({ ...project, name: "Payments" });
    expect(changes).toHaveLength(2);
    expect(logs.at(-1)).toBe(`Renamed the project ${project.id}`);
    expect(logs).toHaveLength(2);
    expect(refusal(() => projects.rename("nobody", "x"))).toEqual({
      code: "not_found",
      message: 'No folder has the id "nobody"',
    });
  });

  test("a change that fails in the database leaves the directory unchanged", () => {
    const { db, projects, directory } = setup();
    const project = projects.add("/code/api");
    db.exec(`
      CREATE TEMP TRIGGER refuse_insert BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END;
      CREATE TEMP TRIGGER refuse_update BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END;
    `);
    expect(() => projects.add("/code/web")).toThrow(/disk full/);
    expect(() => projects.rename(project.id, "Payments")).toThrow(/disk full/);
    expect(directory.seq).toBe(1);
    expect(projects.at("/code/web")).toBeUndefined();
    expect(db.isTransaction).toBe(false);
    expect(db.prepare("SELECT name FROM projects").all()).toEqual([{ name: "api" }]);
  });

  test("only a committed archive changes a live folder and its directory entry", () => {
    const { db, projects, directory } = setup();
    const { id } = projects.add("/code/api");
    const original = projects.setShared(id, { key: "folder:api" });
    const seq = directory.seq;
    const archive = () => projects.setArchived({ id, archived: true });
    db.exec(`
      CREATE TEMP TRIGGER reject_archive BEFORE INSERT ON settings
      BEGIN SELECT RAISE(ABORT, 'disk full'); END;
    `);
    expect(archive).toThrow("disk full");
    expect(projects.at(original.path)).toEqual(original);
    expect(directory.seq).toBe(seq);
    db.exec("DROP TRIGGER reject_archive");
    expect(archive()).toEqual({ ...original, archived: true });
    expect(archive()).toEqual(projects.at(original.path));
    expect(directory.seq).toBe(seq + 1);
    expect(directory.get("project", id)?.data).toMatchObject({
      archived: true,
      sharedKey: "folder:api",
    });
    const saved = () =>
      db.prepare("SELECT value FROM settings WHERE name = ?").get("folder-archived:" + id);
    expect(saved()).toEqual({ value: "true" });
    const reopened = setup(maxProjects, db);
    reopened.projects.load();
    expect(reopened.projects.get(id)?.archived).toBe(true);
    reopened.projects.setArchived({ id, archived: false });
    expect(reopened.directory.get("project", id)?.data).not.toHaveProperty("archived");
    expect(saved()).toBeUndefined();
  });

  test("loading puts every stored project in the directory, in the order they were added", () => {
    const { db, projects } = setup();
    const added = ["/z", "/a", "/m"].map((path) => projects.add(path));
    const directory = new Directory();
    directory.put({ kind: "machine", id: "m1", data: { name: "workstation" } });
    const loaded = new Projects({
      db,
      directory,
      log: () => {},
      limit: maxProjects,
      defaultTrust: () => "ask",
    });
    loaded.load();
    const { result } = directory.subscribe(undefined, () => {});
    expect(result.entities).toEqual([
      { kind: "machine", id: "m1", seq: 1, data: { name: "workstation" } },
      ...added.map((project, index) => ({
        kind: "project",
        id: project.id,
        seq: index + 2,
        data: { name: project.name, path: project.path, trust: "ask" },
      })),
    ]);
    expect(loaded.at("/a")?.id).toBe(added[1]?.id);
  });
});

function load(db: ReturnType<typeof memoryDatabase>) {
  const directory = new Directory();
  const projects = new Projects({
    db,
    directory,
    log: () => {},
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  projects.load();
  return { directory, projects };
}

describe("folder icon choices", () => {
  const folderMark = { kind: "symbol", name: "rocket", color: 5 } as const;

  test("connected clients see icon choices in both directions and rejected writes change nothing", async ({
    onTestFinished,
  }) => {
    const { db, projects } = setup();
    const { id: project } = projects.add("/nonexistent/atlas");
    const directory = new Directory();
    const stops: (() => Promise<void>)[] = [];
    const handlers = setupHandlers({
      db,
      directory,
      runGit: async () => ({ code: 128, stdout: Buffer.alloc(0), cut: false, stderr: "" }),
      onStop: (stop) => stops.push(stop),
    });
    const desktop = setupConnection({ directory, handlers });
    const phone = setupConnection({ directory, handlers });
    const older = setupConnection({ directory, handlers });
    onTestFinished(async () => {
      desktop.connection.closed();
      phone.connection.closed();
      older.connection.closed();
      for (const stop of stops) await stop();
      db.close();
    });
    for (const client of [desktop, phone]) {
      client.hello(["project-choices", "folder-custom-icons"]);
      client.request(1, "directory.subscribe", {});
      expect(await client.reply(1)).toMatchObject({ result: { reset: true } });
    }
    const emoji = { kind: "emoji", value: "👩🏽‍💻" };
    const initials = { kind: "initials", value: "A٣", color: 17 };
    let id = 1;
    for (const [from, to] of [
      [desktop, phone],
      [phone, desktop],
    ]) {
      for (const choice of [
        { icon: "", folderMark },
        { icon: "logo.png" },
        { icon: "", folderMark: emoji },
        { icon: "" },
        { icon: "", folderMark: initials },
      ]) {
        const before = to.sent.length;
        from.request(++id, "projects.setChoices", { project, ...choice });
        expect(await from.reply(id)).toMatchObject({ result: {} });
        if (!("folderMark" in choice))
          expect(directory.get("project", project)?.data).not.toHaveProperty("folderMark");
        expect(to.sent.slice(before)).toContainEqual(
          expect.objectContaining({
            type: "event",
            name: "directory.changed",
            data: expect.objectContaining({
              entities: [
                expect.objectContaining({ id: project, data: expect.objectContaining(choice) }),
              ],
            }),
          }),
        );
      }
    }
    const before = directory.seq;
    for (const invalid of [
      { ...folderMark, name: "unknown" },
      { ...folderMark, color: -1 },
      { ...initials, value: "ABC" },
      { ...emoji, value: "hello" },
      { ...emoji, value: "🌿🌿" },
    ]) {
      phone.request(++id, "projects.setChoices", { project, icon: "", folderMark: invalid });
      expect(await phone.reply(id)).toMatchObject({ error: { code: "invalid_params" } });
    }
    expect(directory.seq).toBe(before);
    expect(load(db).projects.get(project)?.choices).toEqual({ icon: "", folderMark: initials });
    older.hello(["project-choices"]);
    older.request(1, "projects.setChoices", { project, icon: "" });
    expect(await older.reply(1)).toMatchObject({ result: {} });
    expect(load(db).projects.get(project)?.choices).toEqual({ icon: "" });
    expect(directory.get("project", project)?.data).not.toHaveProperty("folderMark");
    desktop.request(++id, "projects.setChoices", { project, icon: null, folderMark: null });
    expect(await desktop.reply(id)).toMatchObject({ result: {} });
    expect(load(db).projects.get(project)?.choices).toEqual({});
    expect(directory.get("project", project)?.data).not.toHaveProperty("icon");
    expect(directory.get("project", project)?.data).not.toHaveProperty("folderMark");
  });

  test("a folder can keep either browser choice across restarts and go back to inheritance", () => {
    const { db, projects } = setup();
    const { id: project } = projects.add("/code/shop");
    for (const agentBrowserAccess of [false, true, null]) {
      projects.setChoices({ project, agentBrowserAccess });
      projects.setChoices({ project, startMode: "ask" });
      const again = load(db);
      const entry = again.directory.get("project", project)?.data;
      expect(entry).toMatchObject({ startMode: "ask" });
      if (agentBrowserAccess === null) expect(entry).not.toHaveProperty("agentBrowserAccess");
      else expect(entry).toMatchObject({ agentBrowserAccess });
    }
  });

  test("folder agent changes merge, survive reload and reset independently", () => {
    const { db, projects } = setup();
    const { id: project } = projects.add("/code/api");
    projects.setChoices({ project, agentOverride: { agent: "one", enabled: false } });
    projects.setChoices({ project, agentOverride: { agent: "two", enabled: true } });
    projects.setChoices({ project, startMode: "ask" });
    const next = load(db);
    expect(next.directory.get("project", project)?.data).toMatchObject({
      agentOverrides: { one: false, two: true },
      startMode: "ask",
    });
    next.projects.setChoices({ project, agentOverride: { agent: "one", enabled: null } });
    expect(load(db).projects.get(project)?.choices?.agentOverrides).toEqual({ two: true });
    next.projects.setChoices({ project, agentOverride: { agent: "two", enabled: null } });
    expect(load(db).projects.get(project)?.choices).toEqual({ startMode: "ask" });
  });

  test("a restart keeps each choice and a legacy icon write clears only the mark", () => {
    const { db, projects, changes } = setup();
    const { id: project } = projects.add("/code/api");
    const commands = [{ name: "Test", line: "make test" }];
    const gitText = { style: "custom", rules: "Include the issue number" } as const;
    projects.setChoices({ project, commands, startMode: "ask", gitText });
    projects.setChoices({ project, icon: "", folderMark });
    expect(changes).toHaveLength(3);
    projects.setChoices({ project, startMode: "full-access" });
    const other = { commands, gitText, startMode: "full-access" };
    const loaded = load(db);
    expect(loaded.directory.get("project", project)?.data).toMatchObject({
      ...other,
      icon: "",
      folderMark,
    });
    for (const icon of ["public/logo.png", "", null]) {
      loaded.projects.setChoices({ project, icon: "", folderMark });
      loaded.projects.setChoices({ project, icon });
      const again = load(db);
      expect(again.projects.get(project)?.choices).toEqual({
        ...other,
        ...(icon !== null && { icon }),
      });
      expect(again.directory.get("project", project)?.data).not.toHaveProperty("folderMark");
    }
  });

  test("the mark and the path change in one transaction and a bad stored value leaves the letter", () => {
    const { db, projects, directory } = setup();
    const { id: project } = projects.add("/code/app");
    projects.setChoices({ project, icon: "", folderMark });
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(() => projects.setChoices({ project, icon: null, folderMark: null })).toThrow(
      /disk full/,
    );
    expect(directory.seq).toBe(2);
    expect(load(db).projects.get(project)?.choices).toEqual({ icon: "", folderMark });
    db.prepare("UPDATE settings SET value = ? WHERE name = ?").run(
      JSON.stringify({ kind: "unknown" }),
      "folder-mark:" + project,
    );
    expect(load(db).projects.get(project)?.choices).toEqual({ icon: "" });
  });
});

describe("a project's trust", () => {
  test.each<ProjectTrust>(["ask", "trusted", "untrusted"])(
    "an add gives the project the default trust %s, stores it and shows it",
    (trust) => {
      const { projects, defaults, db, directory } = setup();
      defaults.trust = trust;
      const project = projects.add("/code/api");
      expect(project.trust).toBe(trust);
      expect(db.prepare("SELECT trust FROM projects").all()).toEqual([{ trust }]);
      expect(directory.get("project", project.id)?.data.trust).toBe(trust);
    },
  );

  test("a new project takes the default as it is at the add, and later changes leave it alone", () => {
    const { projects, defaults } = setup();
    defaults.trust = "trusted";
    const first = projects.add("/code/api");
    defaults.trust = "untrusted";
    expect(projects.add("/code/web").trust).toBe("untrusted");
    expect(projects.get(first.id)?.trust).toBe("trusted");
  });

  test("a change stores the trust, changes the directory once and logs one line", () => {
    const { projects, db, directory, changes, logs } = setup();
    const { id } = projects.add("/code/api");
    expect(projects.setTrust(id, "trusted")).toBe(true);
    expect(projects.get(id)?.trust).toBe("trusted");
    expect(db.prepare("SELECT trust FROM projects").all()).toEqual([{ trust: "trusted" }]);
    expect(directory.get("project", id)?.data).toEqual({
      name: "api",
      path: "/code/api",
      trust: "trusted",
    });
    expect(changes).toHaveLength(2);
    expect(changes.at(-1)?.entities).toHaveLength(1);
    expect(logs.at(-1)).toBe(`Set the trust of the project ${id} to trusted`);
    expect(logs).toHaveLength(2);
  });

  test("the trust a project has changes nothing, and writes nothing", () => {
    const { projects, changes, logs, db } = setup();
    const { id } = projects.add("/code/api");
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'written'); END",
    );
    expect(projects.setTrust(id, "ask")).toBe(false);
    db.exec("DROP TRIGGER refuse");
    projects.setTrust(id, "untrusted");
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'written'); END",
    );
    expect(projects.setTrust(id, "untrusted")).toBe(false);
    expect(changes).toHaveLength(2);
    expect(logs).toHaveLength(2);
  });

  test("a project that does not exist is not_found", () => {
    const { projects } = setup();
    expect(refusal(() => projects.setTrust("nobody", "trusted"))).toEqual({
      code: "not_found",
      message: 'No folder has the id "nobody"',
    });
  });

  test("a change that fails in the database leaves the project, the directory and the log as they were", () => {
    const { db, projects, directory, logs } = setup();
    const { id } = projects.add("/code/api");
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE UPDATE ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    expect(() => projects.setTrust(id, "trusted")).toThrow(/disk full/);
    expect(projects.get(id)?.trust).toBe("ask");
    expect(directory.seq).toBe(1);
    expect(logs).toHaveLength(1);
    expect(db.isTransaction).toBe(false);
  });

  test("writeTrust only writes: memory and the directory follow when the caller says it committed", () => {
    const { db, projects, directory, logs } = setup();
    const { id } = projects.add("/code/api");
    db.exec("BEGIN IMMEDIATE");
    projects.writeTrust(id, "trusted");
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT trust FROM projects").all()).toEqual([{ trust: "ask" }]);
    expect(projects.get(id)?.trust).toBe("ask");
    expect(directory.seq).toBe(1);
    db.exec("BEGIN IMMEDIATE");
    projects.writeTrust(id, "trusted");
    db.exec("COMMIT");
    expect(projects.get(id)?.trust).toBe("ask");
    expect(projects.trustStored(id, "trusted")).toBe(true);
    expect(projects.get(id)?.trust).toBe("trusted");
    expect(directory.get("project", id)?.data.trust).toBe("trusted");
    expect(logs.at(-1)).toBe(`Set the trust of the project ${id} to trusted`);
    expect(projects.trustStored(id, "trusted")).toBe(false);
    expect(directory.seq).toBe(2);
  });

  test("loading reads each stored trust, and one this server does not know is read as ask", () => {
    const { db, projects } = setup();
    const [a, b, c] = ["/a", "/b", "/c"].map((path) => projects.add(path));
    db.prepare("UPDATE projects SET trust = ? WHERE id = ?").run("trusted", a?.id);
    db.prepare("UPDATE projects SET trust = ? WHERE id = ?").run("untrusted", b?.id);
    db.prepare("UPDATE projects SET trust = ? WHERE id = ?").run("sometimes", c?.id);
    const loaded = load(db);
    expect(["/a", "/b", "/c"].map((path) => loaded.projects.at(path)?.trust)).toEqual([
      "trusted",
      "untrusted",
      "ask",
    ]);
    expect(loaded.directory.get("project", c?.id ?? "")?.data.trust).toBe("ask");
  });
});

describe("a project's variables", () => {
  const rows = [
    { name: "API_BASE", value: "https://api.example.test" },
    { name: "API_KEY", secret: true as const },
  ];

  test("a change stores them, puts them in the directory once, and the same list changes nothing", () => {
    const { projects, db, directory, changes, logs } = setup();
    const { id } = projects.add("/code/api");
    expect(projects.setVariables(id, rows)).toBe(true);
    expect(projects.get(id)?.env).toEqual(rows);
    expect(db.prepare("SELECT env FROM projects").all()).toEqual([{ env: JSON.stringify(rows) }]);
    expect(directory.get("project", id)?.data.env).toEqual(rows);
    expect(logs.at(-1)).toBe(`Changed the environment variables of the project ${id}`);
    expect(projects.setVariables(id, rows)).toBe(false);
    expect(changes).toHaveLength(2);
    expect(projects.setVariables(id, [])).toBe(true);
    expect(directory.get("project", id)?.data).not.toHaveProperty("env");
    expect(refusal(() => projects.setVariables("nobody", rows)).code).toBe("not_found");
  });

  test("loading reads them, and a stored list this server cannot read is read as none", () => {
    const { db, projects } = setup();
    const [a, b] = ["/a", "/b"].map((path) => projects.add(path));
    projects.setVariables(a?.id ?? "", rows);
    db.prepare("UPDATE projects SET env = ? WHERE id = ?").run('[{"name":"1BAD"}]', b?.id);
    const loaded = new Projects({
      db,
      directory: new Directory(),
      log: () => {},
      limit: maxProjects,
      defaultTrust: () => "ask",
    });
    loaded.load();
    expect(loaded.at("/a")?.env).toEqual(rows);
    expect(loaded.at("/b")?.env).toEqual([]);
  });
});

describe("the handlers", () => {
  test("an archive reaches subscribers before the reply and refuses a private folder", async () => {
    const { projects, db } = setup();
    const { id } = projects.add("/nonexistent/code/api", "trusted");
    const dataDir = "/nonexistent/data";
    projects.add(privateRoot(dataDir) + "/private", "ask", "private");
    const directory = new Directory();
    const handlers = setupHandlers({ db, dataDir, directory });
    const desktop = setupConnection({ handlers, directory });
    const phone = setupConnection({ handlers, directory });
    for (const client of [desktop, phone]) {
      client.hello(["folder-archive"]);
      client.request(1, "directory.subscribe", {});
      expect(await client.reply(1)).toHaveProperty("result");
    }
    const original = directory.get("project", id)!.data;
    const archived = { ...original, archived: true };
    desktop.request(2, "projects.setArchived", { id, archived: true });
    expect(await desktop.reply(2)).toMatchObject({ result: { project: { id, ...archived } } });
    const event = {
      name: "directory.changed",
      data: { entities: [{ kind: "project", id, data: archived }] },
    };
    expect(desktop.sent.at(-2)).toMatchObject(event);
    expect(phone.sent.at(-1)).toMatchObject(event);
    phone.request(2, "projects.setArchived", { id, archived: false });
    expect(await phone.reply(2)).toMatchObject({ result: { project: { id, ...original } } });
    expect(directory.get("project", id)!.data).toEqual(original);
    const seq = directory.seq;
    for (const [index, target] of ["private", "missing"].entries()) {
      const request = index + 3;
      phone.request(request, "projects.setArchived", { id: target, archived: false });
      expect(await phone.reply(request)).toMatchObject({
        error: { code: target === "private" ? "not_allowed" : "not_found" },
      });
    }
    expect(directory.seq).toBe(seq);
  });

  test("a failed commit gives internal, and the directory is unchanged", async () => {
    const db = memoryDatabase();
    const directory = new Directory();
    const handlers = setupHandlers({ db, directory, home: "/", dataDir: "/nonexistent" });
    let replied!: () => void;
    const reply = new Promise<void>((resolve) => {
      replied = resolve;
    });
    const client = setupConnection({
      handlers,
      directory,
      onMessage(message) {
        if (message.type === "reply" && message.id === 1) replied();
      },
    });
    client.hello();
    const seq = directory.seq;
    db.exec(
      "CREATE TEMP TRIGGER refuse BEFORE INSERT ON projects BEGIN SELECT RAISE(ABORT, 'disk full'); END",
    );
    client.request(1, "projects.add", { path: "/" });
    await reply;
    expect(client.sent).toContainEqual({
      type: "reply",
      id: 1,
      error: { code: "internal", message: "The method projects.add failed in the server" },
    });
    expect(directory.seq).toBe(seq);
  });

  test("a refusal is no failure: it is not logged", async () => {
    const client = setupConnection();
    client.hello();
    client.request(1, "projects.rename", { id: "nobody", name: "x" });
    await vi.waitFor(() =>
      expect(client.sent).toContainEqual({
        type: "reply",
        id: 1,
        error: { code: "not_found", message: 'No folder has the id "nobody"' },
      }),
    );
    expect(client.logs).toEqual([]);
  });
});

describe("the largest directory the rules allow", () => {
  /**
   * A real path of 4,095 bytes, the most Linux allows, made of one character between slashes,
   * each part at most 255 bytes.
   */
  function longestPath(character: string): string {
    let path = "";
    while (Buffer.byteLength(path) < 4095) {
      const room = Math.min(4095 - Buffer.byteLength(path) - 1, 255);
      const part = character.repeat(Math.floor(room / Buffer.byteLength(character)));
      if (part === "") break;
      path += `/${part}`;
    }
    return path;
  }

  function snapshot(character: string): Uint8Array {
    const path = longestPath(character);
    const entities: Entity[] = [
      {
        kind: "machine",
        id: "5f0c2a8e-7d41-4b6a-9e3c-1a2b3c4d5e6f",
        seq: Number.MAX_SAFE_INTEGER,
        data: { name: "🐋".repeat(255) },
      },
    ];
    for (let index = 0; index < maxProjects; index++) {
      entities.push({
        kind: "project",
        id: `3b9e1f4a-62c8-4d0e-a7b5-${String(index).padStart(12, "0")}`,
        seq: Number.MAX_SAFE_INTEGER,
        data: { name: "🐋".repeat(100), path, trust: "untrusted" },
      });
    }
    return encodeMessage({
      type: "reply",
      id: Number.MAX_SAFE_INTEGER,
      result: {
        epoch: "e".repeat(100),
        seq: Number.MAX_SAFE_INTEGER,
        reset: true,
        entities,
      },
    });
  }

  test("1,000 projects on the longest paths of the characters that take most room in JSON fit in one frame", () => {
    // Without control characters, `"` and a backslash take most room in JSON: two bytes for one.
    for (const character of ["\\", '"', "🐋"]) {
      expect(Buffer.byteLength(longestPath(character))).toBeGreaterThan(4000);
      expect(snapshot(character).length, character).toBeLessThan(maxFrameLength);
    }
  });

  test("paths made of control characters, which the rules refuse, would not fit", () => {
    expect(() => snapshot("\u0001")).toThrow(RangeError);
  });
});

test("setup keeps its exact approval across an old editor and a reload", () => {
  const { projects, db } = setup();
  const { id: project } = projects.add("/demo/trees");
  const install = { name: "Install", line: "make install" };
  const other = { name: "Dev", line: "make dev" };
  const page = "http://localhost:5173/";
  const saved = () => projects.get(project)?.choices?.commands;
  const approved = { ...install, page, setup: true, waitForSetup: true };
  projects.setChoices({ project, commands: [approved, other] });
  projects.setChoices({ project, commands: [other, install], expectedCommands: [install, other] });
  expect(saved()).toEqual([other, approved]);
  expect(
    refusal(() =>
      projects.setChoices({
        project,
        commands: [],
        expectedCommands: [other, { ...install, setup: false }],
      }),
    ),
  ).toMatchObject({ code: "conflict" });
  const concurrent = { ...approved, waitForSetup: false };
  projects.setChoices({ project, commands: [other, { ...install, setup: true }] });
  expect(saved()).toEqual([other, approved]);
  expect(
    refusal(() =>
      projects.setChoices({ project, commands: [], expectedCommands: [other, concurrent] }),
    ),
  ).toMatchObject({ code: "conflict" });
  projects.setChoices({ project, commands: [concurrent], expectedCommands: [other, approved] });
  expect(saved()).toEqual([{ ...install, page, setup: true }]);
  projects.setChoices({ project, commands: [approved] });
  const changed = { ...install, line: "make all" };
  projects.setChoices({ project, commands: [changed, other] });
  expect(saved()).toEqual([{ ...changed, page }, other]);
  projects.setChoices({ project, commands: [approved, other] });
  const renamed = { ...install, name: "New" };
  projects.setChoices({ project, commands: [renamed, other] });
  expect(saved()).toEqual([{ ...renamed, page }, other]);
  projects.setChoices({ project, commands: [approved, other] });
  const transferred = { ...other, setup: true, waitForSetup: true };
  projects.setChoices({ project, commands: [install, transferred] });
  expect(saved()).toEqual([{ ...install, page }, transferred]);
  const loaded = new Projects({
    db,
    directory: new Directory(),
    log: () => {},
    limit: maxProjects,
    defaultTrust: () => "ask",
  });
  loaded.load();
  expect(loaded.get(project)?.choices?.commands).toEqual(saved());
  loaded.setChoices({ project, commands: [install, { ...other, setup: false }] });
  expect(loaded.get(project)?.choices?.commands).toEqual([{ ...install, page }, other]);
});

test("repository defaults follow replacement, personal false, removal and restart", async ({
  onTestFinished,
}) => {
  const path = mkdtempSync(join(tmpdir(), "repository-"));
  const file = join(path, "whaleshark.json");
  const { projects, db, directory } = setup();
  onTestFinished(() => {
    projects.stop();
    db.close();
    rmSync(path, { recursive: true, force: true });
  });
  const command = { name: "Dev", line: " run ", setup: true };
  const value = { worktreeByDefault: true, icon: "", commands: [command] };
  writeFileSync(file, JSON.stringify(value));
  const project = projects.add(path).id;
  projects.watchRepositories();
  const read = () => directory.get("project", project)?.data.repositoryDefaults;
  expect(read()).toMatchObject({ icon: "", commands: [{ command, state: "pending" }] });
  expect(projects.worktreeSettings(project)).toMatchObject({
    worktreeByDefault: true,
    worktreeByDefaultSource: "repository",
  });
  projects.setWorktreeSettings({ project, worktreeByDefault: false });
  projects.review({ project, command, allow: true });
  expect(projects.commands(project)).toEqual([command]);
  const other = setup(1000, db).projects;
  other.load();
  expect(other.worktreeSettings(project)).toMatchObject({
    worktreeByDefault: false,
    worktreeByDefaultSource: "personal",
  });
  expect(other.commands(project)).toEqual([command]);
  projects.setWorktreeSettings({ project, worktreeByDefault: null });
  expect(projects.worktreeSettings(project).worktreeByDefault).toBe(true);
  writeFileSync(file + ".new", '{\n "icon": 42,\n "commands": ]}');
  renameSync(file + ".new", file);
  await vi.waitFor(
    () =>
      expect(read()?.error).toMatchObject({
        line: 3,
        message: expect.stringContaining("whaleshark.json"),
      }),
    { timeout: 4000 },
  );
  expect(projects.commands(project)).toEqual([]);
  expect(projects.worktreeSettings(project).worktreeByDefaultSource).toBe("default");
  writeFileSync(
    file,
    JSON.stringify({ ...value, commands: [{ ...command, extra: 1, waitForSetup: false }] }),
  );
  await vi.waitFor(() => expect(read()?.commands[0]?.state).toBe("approved"), { timeout: 4000 });
  const changed = { ...command, line: "run" };
  writeFileSync(file, JSON.stringify({ commands: [changed] }));
  expect(refusal(() => projects.review({ project, command, allow: true })).code).toBe("conflict");
  expect(read()?.commands).toEqual([{ command: changed, state: "changed", previous: command }]);
  projects.setChoices({ project, commands: [command] });
  expect(read()?.commands[0]?.state).toBe("blocked");
  expect(projects.commands(project)).toEqual([command]);
  renameSync(file, file + ".old");
  await vi.waitFor(() => expect(read()).toBeUndefined(), { timeout: 4000 });
  writeFileSync(file, '{\n "icon": invalid,\n "commands": []\n}');
  expect(projects.refreshRepository(project)?.repositoryDefaults?.error?.line).toBe(2);
  for (const invalid of [
    Buffer.from([255]),
    " ".repeat(128 * 1024 + 1),
    '{"icon":"../logo.png"}',
  ]) {
    writeFileSync(file, invalid);
    expect(projects.refreshRepository(project)?.repositoryDefaults?.error).toBeTruthy();
  }
  renameSync(file, file + ".bad");
  symlinkSync(file + ".old", file);
  expect(projects.refreshRepository(project)?.repositoryDefaults?.error).toBeTruthy();
});

test.for([
  {
    line: 4,
    text: '{\n "commands": [\n  {"name":"Dev","line":"run"},\n ],\n "icon": ""\n}\n',
  },
  { line: 2, text: '{\n "icon": ,\n "commands": []\n}\n' },
  { line: 3, text: '{\r\n "extra": [[], {"key": ",]"}],\r\n "commands": [}\r\n}\r\n' },
])(
  "repository JSON reports the unexpected token on line $line",
  ({ text, line }, { onTestFinished }) => {
    const path = mkdtempSync(join(tmpdir(), "repository-"));
    const { projects, db } = setup();
    onTestFinished(() => {
      db.close();
      rmSync(path, { recursive: true, force: true });
    });
    writeFileSync(join(path, "whaleshark.json"), text);
    expect(projects.add(path).repositoryDefaults).toEqual({
      commands: [],
      error: { message: "whaleshark.json — Invalid JSON.", line },
    });
  },
);

test("personal commands take names, the setup role and room before offers in any file order", ({
  onTestFinished,
}) => {
  const path = mkdtempSync(join(tmpdir(), "offers-"));
  const file = join(path, "whaleshark.json");
  const { projects, db } = setup();
  onTestFinished(() => {
    db.close();
    rmSync(path, { recursive: true, force: true });
  });
  const project = projects.add(path).id;
  const personal = Array.from({ length: 19 }, (_, i) => ({
    name: "C" + i,
    line: "run",
    setup: i === 0,
  }));
  const command = { name: "First", line: "first" };
  const other = { name: "Next", line: "next" };
  const setupCommand = { name: "Setup", line: "setup", setup: true };
  writeFileSync(file, JSON.stringify({ commands: [command, other, setupCommand] }));
  projects.review({ project, command, allow: true });
  projects.review({ project, command: other, allow: true });
  projects.review({ project, command: setupCommand, allow: true });
  projects.setChoices({ project, commands: personal });
  writeFileSync(file, JSON.stringify({ commands: [other, setupCommand, command] }));
  expect(projects.commands(project).map((c) => c.name)).toEqual([
    ...personal.map((c) => c.name),
    "First",
  ]);
  expect(projects.get(project)?.repositoryDefaults?.commands).toMatchObject([
    { state: "blocked", reason: expect.stringContaining("20") },
    { state: "blocked", reason: expect.stringContaining("setup") },
    { state: "approved" },
  ]);
  projects.setChoices({ project, commands: [] });
  expect(projects.commands(project)).toEqual([other, setupCommand, command]);
});

test("an older folder editor keeps cleanup only by exact name and line, with setup still independent", () => {
  const { projects, db } = setup();
  const { id: project } = projects.add("/demo/cleanup");
  const dev = {
    name: "Dev",
    line: "make dev",
    page: "http://localhost:3000/",
    setup: true,
    waitForSetup: true,
  };
  const end = { name: "End", line: "make end" };
  const both = { ...dev, cleanup: true };
  const cleanup = { ...end, cleanup: true };
  projects.setChoices({ project, commands: [both, end] });
  const loaded = setup(maxProjects, db).projects;
  loaded.load();
  const saved = () => loaded.get(project)?.choices?.commands;
  expect(saved()).toEqual([both, end]);
  loaded.setChoices({ project, commands: [end, dev], expectedCommands: [dev, end] });
  expect(saved()).toEqual([end, both]);
  expect(
    refusal(() =>
      loaded.setChoices({
        project,
        commands: [],
        expectedCommands: [end, { ...dev, cleanup: false }],
      }),
    ),
  ).toMatchObject({ code: "conflict" });
  loaded.setChoices({ project, commands: [cleanup, dev] });
  expect(saved()).toEqual([cleanup, dev]);
  for (const changed of [
    { ...end, name: "Stop" },
    { ...end, line: "make stop" },
    { ...end, cleanup: false },
  ]) {
    loaded.setChoices({ project, commands: [cleanup, dev] });
    loaded.setChoices({ project, commands: [changed, dev] });
    expect(saved()).toEqual([{ name: changed.name, line: changed.line }, dev]);
  }
});
