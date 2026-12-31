import type { Server } from "node:net";
import { join } from "node:path";
import { errorCode, sessionsGoOnFeature, settingsEntityId } from "@whaleshark/protocol";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { listenWindows } from "../../../../packages/local-server/src/local-server.ts";
import { standIn } from "../../../../packages/local-server/src/test-system.ts";
import { fakeServer, listenFakeServer, temporaryFolder } from "../test-support.ts";
import { WorkWatch } from "./work.ts";

let root: string;
let removeRoot: () => Promise<void>;
let server: Server | undefined;
let watch: WorkWatch;

beforeEach(async () => {
  ({ path: root, remove: removeRoot } = await temporaryFolder());
  watch = new WorkWatch(root);
});

afterEach(async () => {
  watch.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
  server = undefined;
  await removeRoot();
});

const session = (id: string, state: string, archivedAt: number | null = null) => ({
  kind: "session",
  id,
  seq: 1,
  data: {
    project: "p_1",
    agent: "fake",
    title: "",
    state,
    created: 1,
    lastActivity: 1,
    archivedAt,
  },
});
const settings = (updateByItself?: boolean) => ({
  kind: "settings",
  id: settingsEntityId,
  seq: 1,
  data: { defaultPermissionMode: "ask", defaultProjectTrust: "trusted", updateByItself },
});

async function serve(
  answers: { entities?: object[]; reset?: boolean; activity?: Record<string, unknown> },
  protocol = 1,
  features: string[] = [],
) {
  let seq = 0;
  const answer = (method: string) => {
    if (method === "server.activity") return answers.activity ?? { busy: false };
    const { entities = [], reset = seq === 0 } = answers;
    answers.entities = [];
    return { epoch: "e", seq: ++seq, reset, entities };
  };
  server = await listenFakeServer(join(root, "server.sock"), protocol, "1.0.0", answer, features);
  return answers;
}

test("no socket is a server that is stopped", async () => {
  expect(await watch.look()).toEqual({ kind: "stopped" });
});

test("resumable sessions also hold an update until their turns end", async () => {
  const answers = await serve(
    { entities: [session("s_1", "working"), session("s_2", "needs-you")] },
    1,
    [sessionsGoOnFeature],
  );
  expect((await watch.look()).kind).toBe("busy");
  answers.entities = [session("s_1", "done"), session("s_2", "done")];
  answers.activity = { busy: false, midStep: true };
  expect(await watch.look()).toMatchObject({ kind: "idle", midStep: true });
  answers.activity = { busy: true, midStep: true };
  expect((await watch.look()).kind).toBe("busy");
});

test("a session that works or waits for an answer makes the server busy until it ends", async () => {
  const answers = await serve({ entities: [session("s_1", "working"), session("s_2", "idle")] });
  expect((await watch.look()).kind).toBe("busy");
  expect((await watch.look()).kind).toBe("busy");
  answers.entities = [session("s_1", "needs-you")];
  expect((await watch.look()).kind).toBe("busy");
  answers.entities = [session("s_1", "done")];
  expect((await watch.look()).kind).toBe("idle");
  answers.entities = [session("s_2", "working", 5)];
  expect((await watch.look()).kind).toBe("idle");
});

test("what an agent left in the background makes the server busy until it ends", async () => {
  const rests = (end?: object) => {
    const row = session("s_1", "done");
    const background = [
      { id: "b", kind: "subagent", text: "Review", since: 1, canStop: true, ...(end && { end }) },
    ];
    return { ...row, data: { ...row.data, background } };
  };
  const answers = await serve({ entities: [rests()] });
  expect((await watch.look()).kind).toBe("busy");
  expect((await watch.look()).kind).toBe("busy");
  answers.entities = [rests({ at: 2, how: "done" })];
  expect((await watch.look()).kind).toBe("idle");
});

test("a new list replaces what was busy before", async () => {
  const answers = await serve({ entities: [session("s_1", "working")] });
  expect((await watch.look()).kind).toBe("busy");
  answers.reset = true;
  expect((await watch.look()).kind).toBe("idle");
});

test("other work counts, and a server that cannot tell it counts by its sessions", async () => {
  const answers = await serve({ activity: { busy: true } });
  expect((await watch.look()).kind).toBe("busy");
  answers.activity = { code: "internal", message: "Failed" };
  expect((await watch.look()).kind).toBe("silent");
  answers.activity = { code: errorCode.unknownMethod, message: "No" };
  expect((await watch.look()).kind).toBe("idle");
});

test("tells the setting, and nothing when the server does not", async () => {
  const answers = await serve({ entities: [settings()] });
  expect(await watch.look()).toMatchObject({ kind: "idle", updateByItself: undefined });
  answers.entities = [settings(false)];
  expect(await watch.look()).toMatchObject({ kind: "idle", updateByItself: false });
});

test("a session it cannot read is never taken for idle", async () => {
  await serve({ entities: [{ kind: "session", id: "s_1", seq: 1, data: { state: 5 } }] });
  expect((await watch.look()).kind).toBe("incompatible");
});

test("another protocol is incompatible", async () => {
  await serve({}, 2);
  expect(await watch.look()).toEqual({ kind: "incompatible" });
});

test("a server that ends the connection is silent, and is asked again after", async () => {
  await serve({ entities: [session("s_1", "working")] });
  expect((await watch.look()).kind).toBe("busy");
  await new Promise((resolve) => {
    server!.close(resolve);
    watch.close();
  });
  server = undefined;
  expect((await watch.look()).kind).toBe("stopped");
  await serve({});
  expect((await watch.look()).kind).toBe("idle");
});

test("Windows reports missing and refused as stopped, failed authentication as silent and retries discovery", async () => {
  const folder = "C:\\private";
  const { system, listeners } = standIn();
  watch = new WorkWatch(folder, system);
  expect(await watch.look()).toEqual({ kind: "stopped" });
  const listener = await listenWindows(folder, system, () => {});
  const [pipe] = listeners.keys();
  listeners.clear();
  expect(await watch.look()).toEqual({ kind: "stopped" });
  listeners.set(pipe, (socket) => socket.once("data", () => socket.end(Buffer.alloc(64))));
  expect(await watch.look()).toEqual({ kind: "silent" });
  listener.close();
  const restarted = await listenWindows(
    folder,
    system,
    fakeServer(1, "1.0.0", (method) =>
      method === "server.activity"
        ? { busy: false }
        : { epoch: "e", seq: 1, reset: true, entities: [] },
    ),
  );
  try {
    expect(await watch.look()).toMatchObject({ kind: "idle" });
  } finally {
    restarted.close();
  }
});
