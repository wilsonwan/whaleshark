import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { readEvent, readOutcome } from "../desktop/server";
import { changed, done, input, refused, running } from "../test/clones";
import { connectedState, fakeServer, onLocal, result } from "../test/server";
import { project } from "../test/sessions";
import { checkClone, cloneStore, unknownClone } from "./clones";
import { createMockSource } from "./mock";
import { folder, link } from "./mock-folders";
import { failed, ok, type Outcome } from "./project-actions";
import { sampleFolderTree } from "./sample-folders";
import { createServerSource } from "./server-source";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const settle = () => vi.advanceTimersByTimeAsync(0);

async function desktop() {
  const fake = fakeServer(connectedState(1), true);
  const source = createServerSource(fake.server);
  await settle();
  return { fake, source };
}

const directory = { epoch: "e", seq: 1, reset: true, entities: [] };

test("the same parser suggests a name for all address forms and keeps a person's edit", () => {
  for (const url of [
    "https://host/a/one.git///",
    "ssh://git@[::1]:65535/one.git",
    "git@host:a/one",
    "host:one.git.git",
  ]) {
    const checked = checkClone({ url: "  " + url + " ", parent: "/" });
    const name = url.endsWith(".git.git") ? "one.git" : "one";
    expect(checked.input).toEqual({ url, name, parent: "/" });
    expect(checked.destination).toBe("/" + name);
  }
  for (const url of [
    "",
    "-x",
    "https://someone@host/x",
    "https://u:p@host/x",
    "git://host/x",
    "http://host/x",
    "file:///foo",
    "/tmp/dir",
    "host::helper",
    "ssh://host:0/x",
    "ssh://host:65536/x",
    "ssh://-user@host/x",
    "ssh://-host/x",
    "ssh://host/",
    "host:a b",
    "host:a\\b",
    "host:a\u0001",
    "host:a\ud800",
    "a".repeat(65) + "@host:x",
    "a".repeat(254) + ":x",
  ]) {
    expect(checkClone({ ...input, url })).toMatchObject({
      input: null,
      urlError: expect.any(String),
    });
  }
  const url = "host:" + "🐋".repeat(2043);
  const parent = "/" + "🐋".repeat(4095);
  const name = "🐋".repeat(63) + " a ";
  expect(checkClone({ url, parent, name }).input).toEqual({ url, parent, name });
  expect(checkClone({ ...input, url: url + "x" }).input).toBeNull();
  expect(checkClone({ ...input, parent: parent + "x" }).input).toBeNull();
  for (const bad of [
    "",
    ".",
    "..",
    "-bad",
    "a/b",
    "a\u007f",
    "a\u0080",
    "a\ud800",
    name + "a",
    "a".repeat(256),
  ]) {
    expect(checkClone({ ...input, name: bad })).toMatchObject({
      input: null,
      nameError: expect.any(String),
    });
  }
});

test("the checked reader accepts two running jobs and eight maximum endings and bounds method errors", () => {
  const largest = {
    url: "host:" + "🐋".repeat(2043),
    parent: "/" + "🐋".repeat(4095),
    name: "a".repeat(255),
    percent: 100,
    received: Number.MAX_SAFE_INTEGER,
  };
  const clones = [
    running(10),
    running(9),
    ...Array.from({ length: 8 }, (_, i) => ({ ...refused(8 - i), message: "🐋".repeat(500) })),
  ].map((job) => ({ ...job, ...largest }));
  const event = { kind: "event", name: "clones.changed", connection: 1, data: { clones } };
  expect(readEvent(event)).toEqual(event);
  expect(readOutcome("clones.subscribe", result({ clones }))).toEqual(result({ clones }));
  for (const extra of [running(11), refused(11)]) {
    expect(readEvent({ ...event, data: { clones: [...clones, extra] } })).toEqual({
      kind: "invalid",
    });
  }
  for (const method of ["projects.clone", "clones.cancel", "clones.subscribe"] as const) {
    const error = { outcome: "error", code: "failed", message: "🐋".repeat(2001) };
    expect(readOutcome(method, error)).toEqual({ ...error, message: "🐋".repeat(2000) });
  }
});

test("one subscription keeps only the newest event during the initial read, independently of directory sync", async () => {
  const { fake, source } = await desktop();
  const notify = vi.fn();
  const stop = source.subscribeClones(notify);
  source.subscribeClones(vi.fn());
  source.retryClones();
  expect(
    fake.requests.filter((r) => r.method === "clones.subscribe").map((r) => r.params),
  ).toStrictEqual([{}]);
  const initial = source.getClones();
  changed(fake, [running()]);
  changed(fake, [running(2), done]);
  expect(source.getClones()).toBe(initial);
  expect((await source.startClone(input)).ok).toBe(false);
  fake.replyTo("clones.subscribe", result({ clones: [] }));
  await settle();
  expect(source.getClones().clones).toEqual([running(2), done]);
  expect(notify).toHaveBeenCalledTimes(1);
  expect((await source.startClone(input)).ok).toBe(false);
  fake.subscribed(1, directory);
  await settle();
  source.retryClones();
  expect(fake.waiting()).toEqual(["agents.list"]);
  stop();
  changed(fake, [done]);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(source.getClones().clones).toEqual([done]);
  source.close();
  expect(source.getClones().clones).toEqual([]);
  changed(fake, [running()]);
  expect(source.getClones().current).toBe(false);
});

test("only the snapshot settles a stop, including a failed stop or a successful late stop", async () => {
  const { fake, source } = await desktop();
  fake.replyTo("clones.subscribe", result({ clones: [running()] }));
  await settle();
  const first = source.cancelClone(done.id);
  await source.cancelClone(done.id);
  changed(fake, [running(2), running()]);
  expect(source.getClones().stops.get(done.id)).toBe("waiting");
  expect(
    fake.requests.filter((r) => r.method === "clones.cancel").map((r) => r.params),
  ).toStrictEqual([{ clone: done.id }]);
  fake.replyTo("clones.cancel", { outcome: "error", code: "failed", message: "Could not stop" });
  expect((await first).ok).toBe(false);
  expect(source.getClones().stops.get(done.id)).toMatchObject({ message: "Could not stop" });
  const again = source.cancelClone(done.id);
  fake.replyTo("clones.cancel", result({}));
  expect((await again).ok).toBe(true);
  expect(source.getClones().clones[1]?.state).toBe("running");
  const late = source.cancelClone(done.id);
  changed(fake, [done]);
  fake.replyTo("clones.cancel", result({}));
  await late;
  expect(source.getClones().stops.size).toBe(0);
  expect(source.getClones().clones).toEqual([done]);
  await source.cancelClone(done.id);
  expect(fake.waiting()).not.toContain("clones.cancel");
});

test("a drop ends outstanding writes as lost, keeps stale data and rejects old events and replies", async () => {
  const { fake, source } = await desktop();
  fake.subscribed(1, directory);
  fake.replyTo("clones.subscribe", result({ clones: [running()] }));
  await settle();
  for (const values of [
    { ...input, url: "/local" },
    { ...input, name: "-x" },
  ])
    expect((await source.startClone(values)).ok).toBe(false);
  const start = source.startClone({ ...input, url: " " + input.url + " " });
  const cancel = source.cancelClone(done.id);
  expect(
    fake.requests.filter((r) => r.method === "projects.clone").map((r) => r.params),
  ).toStrictEqual([input]);
  fake.setState({ ...onLocal, state: "connecting" });
  expect(await start).toEqual({ ok: false, failure: { message: unknownClone } });
  expect((await cancel).ok).toBe(false);
  expect(source.getClones()).toMatchObject({ current: false, clones: [running()] });
  expect((await source.cancelClone(done.id)).ok).toBe(false);
  fake.setState(connectedState(2));
  fake.subscribed(2, directory);
  await settle();
  expect((await source.startClone(input)).ok).toBe(false);
  fake.replyTo("clones.subscribe", result({ clones: [running()] }, 2));
  await settle();
  const fresh = source.getClones();
  changed(fake, [done]);
  fake.replyTo("projects.clone", result({ clone: done.id }));
  fake.replyTo("clones.cancel", { outcome: "error", code: "failed", message: "late" });
  await settle();
  expect(source.getClones()).toBe(fresh);
  expect(fake.waiting()).toEqual(["agents.list", "agents.list"]);
  changed(fake, [], 2);
  expect(source.getClones().clones).toEqual([]);
});

test("switching away and back retires pending snapshots even when connection numbers match", async () => {
  const { fake, source } = await desktop();
  const first = source.getClones().target;
  changed(fake, [done]);
  fake.setState(connectedState(1, "0", [], "remote"));
  changed(fake, [running(2)]);
  fake.setState(connectedState(1));
  expect(source.getClones().target).not.toBe(first);
  const pending = fake.requests.filter((r) => r.method === "clones.subscribe");
  expect(pending).toHaveLength(3);
  pending[2]!.resolve(result({ clones: [] }));
  await settle();
  const fresh = source.getClones();
  expect(fresh).toMatchObject({ current: true, clones: [] });
  pending[1]!.resolve(result({ clones: [running(2)] }));
  pending[0]!.resolve(result({ clones: [done] }));
  await settle();
  expect(source.getClones()).toBe(fresh);
  fake.setState(connectedState(2));
  source.close();
  fake.requests
    .findLast((r) => r.method === "clones.subscribe")!
    .resolve(result({ clones: [done] }, 2));
  await settle();
  expect(source.getClones()).toMatchObject({ current: false, clones: [] });
});

test("retry resubscribes once and an old server affects only its own machine", async () => {
  const { fake, source } = await desktop();
  fake.replyTo("clones.subscribe", { outcome: "failure", reason: "timeout" });
  await settle();
  expect(source.getClones().failure?.message).toContain("in time");
  source.retryClones();
  source.retryClones();
  fake.replyTo("clones.subscribe", { outcome: "error", code: "unknown_method", message: "old" });
  await settle();
  source.retryClones();
  expect(fake.waiting()).not.toContain("clones.subscribe");
  expect(source.getClones().failure?.code).toBe("unknown_method");
  fake.setState(connectedState(2, "0", [], "another"));
  fake.replyTo("clones.subscribe", result({ clones: [done] }, 2));
  await settle();
  expect(source.getClones()).toMatchObject({ current: true, failure: null, clones: [done] });
});

test("sample jobs share real paths with Add project, reserve names, stop, and evict the ninth ending", async () => {
  const source = createMockSource({
    projects: [],
    sessions: [],
    folders: {
      home: "/u",
      root: folder({ u: folder({ existing: link("/missing") }), shortcut: link("/u") }),
    },
  });
  const start = (name: string, script = name) =>
    source.startClone({ url: "host:" + script, parent: "/shortcut", name });
  expect(await start("existing")).toMatchObject({ failure: { code: "already_exists" } });
  const held = await start("wait");
  if (!held.ok) throw new Error("not started");
  expect(await start("wait")).toMatchObject({ failure: { code: "already_exists" } });
  await start("demo");
  expect(await start("third")).toMatchObject({ failure: { code: "too_many_clones" } });
  await vi.advanceTimersByTimeAsync(750);
  expect(source.getClones().clones.map((job) => job.percent)).toEqual([25, 25]);
  await vi.runAllTimersAsync();
  expect(source.getState()?.projects).toMatchObject([{ path: "/u/demo" }]);
  expect(source.getClones().clones.map((job) => job.state)).toEqual(["running", "done"]);
  await source.cancelClone(held.value);
  expect(source.getClones().clones[0]?.state).toBe("cancelled");
  source.dismissClone(held.value);
  await start("failed-add");
  await vi.runAllTimersAsync();
  expect(source.getClones().clones[0]).toMatchObject({ state: "failed", project: null });
  expect(await source.listFolder({ path: "/u/failed-add", hidden: false })).toMatchObject({
    ok: true,
  });
  expect(await source.addProject("/u/failed-add")).toMatchObject({ ok: true });
  expect(source.getClones().dismissed.has(held.value)).toBe(true);
  for (let i = 0; i < 7; i++) {
    await start("test" + i, "restricted");
    await vi.runAllTimersAsync();
  }
  expect(source.getClones().clones).toHaveLength(8);
  expect(source.getClones().clones[0]).toMatchObject({
    name: "test6",
    code: "authentication_failed",
  });
  expect(source.getClones().dismissed.size).toBe(0);
});

test("the four browser examples work in the sample home with their suggested names", async () => {
  const folders = sampleFolderTree();
  const source = createMockSource({ projects: [], sessions: [], folders });
  for (const name of ["demo", "restricted", "failed-add", "wait"]) {
    const checked = checkClone({ url: "host:" + name, parent: folders.home });
    const result = await source.startClone(checked.input!);
    expect(result.ok).toBe(true);
    await vi.runAllTimersAsync();
  }
  expect(source.getClones().clones).toMatchObject([
    { state: "running", name: "wait" },
    { state: "failed", name: "failed-add" },
    { state: "failed", code: "authentication_failed" },
    { state: "done", name: "demo" },
  ]);
});

test("a mismatched start reply and a server missing a write never start a second job", async () => {
  const { fake, source } = await desktop();
  fake.subscribed(1, directory);
  fake.replyTo("clones.subscribe", result({ clones: [] }, 2));
  await settle();
  expect(source.getClones().current).toBe(false);
  source.retryClones();
  fake.replyTo("clones.subscribe", result({ clones: [] }));
  await settle();
  const start = source.startClone(input);
  fake.replyTo("projects.clone", result({ clone: done.id }, 2));
  expect(await start).toMatchObject({ failure: { message: unknownClone } });
  const other = source.startClone(input);
  fake.replyTo("projects.clone", { outcome: "error", code: "unknown_method", message: "Old" });
  expect((await other).ok).toBe(false);
  expect(source.getClones().failure?.code).toBe("unknown_method");
  expect(fake.waiting()).not.toContain("projects.clone");
});

test("a stop from the old connection cannot settle a new stop or restore a finished job’s error", async () => {
  const replies: ((result: Outcome<void>) => void)[] = [];
  const store = cloneStore(() => new Promise((resolve) => replies.push(resolve)));
  const { actions } = store;
  store.replace([running()]);
  const old = actions.cancelClone(done.id);
  store.reset(false);
  store.replace([running()]);
  const current = actions.cancelClone(done.id);
  replies[0]!(failed("old stop"));
  await old;
  expect(actions.getClones().stops.get(done.id)).toBe("waiting");
  store.replace([done]);
  const ended = actions.getClones();
  replies[1]!(failed("late stop"));
  await current;
  expect(actions.getClones()).toBe(ended);
});

test("retiring the store drops listeners even without an unsubscribe", () => {
  const store = cloneStore(async () => ok(undefined));
  const listener = vi.fn();
  store.actions.subscribeClones(listener);
  store.replace([]);
  store.close();
  store.replace([]);
  expect(listener).toHaveBeenCalledTimes(1);
});

test("a stop while publishing the sample project leaves exactly one completed job", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const start = await source.startClone({ ...input, parent: "/" });
  if (!start.ok) throw new Error("not started");
  const stop = vi.fn(() => void source.cancelClone(start.value));
  source.subscribe(stop);
  await vi.runAllTimersAsync();
  expect(stop).toHaveBeenCalledOnce();
  const projects = source.getState()!.projects;
  expect(projects).toHaveLength(1);
  expect(source.getClones().clones).toMatchObject([
    { id: start.value, state: "done", project: projects[0]!.id },
  ]);
});

test.each(["final name", "ancestor"])(
  "a staging %s is refused before reserving a sample job",
  async (kind) => {
    const reserved = ".whaleshark-clone-" + done.id;
    const source = createMockSource({
      projects: [],
      sessions: [],
      folders: {
        home: "/",
        root: folder({
          nested: folder({ [reserved]: folder() }),
          alias: link("/nested/" + reserved),
        }),
      },
    });
    const destination =
      kind === "ancestor" ? { parent: "/alias", name: "x" } : { parent: "/", name: reserved };
    expect(await source.startClone({ ...input, ...destination })).toMatchObject({
      failure: { code: "not_allowed" },
    });
    expect(source.getClones().clones).toEqual([]);
    expect(
      (await source.startClone({ ...input, parent: "/", name: ".whaleshark-clone-demo" })).ok,
    ).toBe(true);
  },
);

test.each(["template", "destination"])(
  "the sample bounds the %s path at 4,095 bytes",
  async (kind) => {
    const base = ("/" + "🐋".repeat(60)).repeat(16);
    const component = kind === "template" ? "x" : "a".repeat(100);
    const suffix =
      kind === "template" ? "/.whaleshark-clone-" + done.id + "/template" : "/" + component;
    const last = "a".repeat(4095 - new TextEncoder().encode(base + "/" + suffix).length);
    let root = folder({ [last]: folder(), [last + "b"]: folder() });
    for (const name of base.split("/").slice(1)) root = folder({ [name]: root });
    const source = createMockSource({ projects: [], sessions: [], folders: { home: "/", root } });
    const values = { ...input, parent: base + "/" + last, name: component };
    expect(await source.startClone({ ...values, parent: values.parent + "b" })).toMatchObject({
      failure: { code: "not_allowed" },
    });
    expect(source.getClones().clones).toEqual([]);
    expect((await source.startClone(values)).ok).toBe(true);
  },
);

test("the thousandth project fills the sample directory before another clone can reserve a job", async () => {
  const source = createMockSource({
    projects: Array.from({ length: 999 }, (_, i) => project(String(i))),
    sessions: [],
  });
  expect((await source.startClone({ ...input, parent: "/" })).ok).toBe(true);
  await vi.runAllTimersAsync();
  const full = source.getClones();
  expect(full.clones).toMatchObject([{ state: "done" }]);
  expect(await source.startClone({ ...input, parent: "/", name: "other" })).toMatchObject({
    failure: { code: "too_many_projects" },
  });
  expect(source.getClones()).toBe(full);
});

test("an old subscription reply cannot overwrite a fresh snapshot on the same machine", async () => {
  const { fake, source } = await desktop();
  const first = fake.requests.find((r) => r.method === "clones.subscribe")!;
  fake.setState({ ...onLocal, state: "connecting" });
  fake.setState(connectedState(2));
  const latest = fake.requests.findLast((r) => r.method === "clones.subscribe")!;
  latest.resolve(result({ clones: [running(2)] }, 2));
  await settle();
  const fresh = source.getClones();
  expect(fresh).toMatchObject({ current: true, clones: [running(2)] });
  first.resolve(result({ clones: [done] }));
  await settle();
  expect(source.getClones()).toBe(fresh);
});
