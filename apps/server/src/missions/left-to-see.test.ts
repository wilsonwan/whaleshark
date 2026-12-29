import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import type { ToolStatus } from "@whaleshark/protocol";
import { newsQuietMs } from "./hold.ts";
import { staysOpen } from "./left-to-see.ts";
import { resolvedItselfNotice } from "./missions.ts";
import { begin, type Harness, settle, setup } from "./test-missions.ts";

const resolves = { resolves: "when this turn ends" };
const open = { resolves: false, note: staysOpen };

/** A project with one thread that works, beside a coordinator that rests. */
async function thread(h: Harness, changes: object = {}) {
  const { id, chief } = await begin(h, changes);
  const { thread, session } = await h.result<{ thread: string; session: { id: string } }>(
    "mission_start_session",
    { title: "Basket", text: "Build the basket" },
    chief,
  );
  await settle();
  await h.end(chief);
  return { id, chief, thread, session: session.id };
}

const close = (h: Harness, session: string, changedFiles?: boolean) =>
  h.result<{ resolves: string | false; note?: string }>("mission_close", { changedFiles }, session);

async function stateOf(h: Harness, id: string) {
  const [thread] = (await h.ask("missions.threads", { id })).threads;
  return thread!.state;
}

let keys = 0;
function edit(h: Harness, session: string, paths: string[], status: ToolStatus = "done") {
  const key = `edit ${++keys}`;
  const changes = paths.map((path) => ({
    change: "modified" as const,
    path,
    binary: false,
    hunks: [],
    linesOmitted: 0,
  }));
  h.report(session, {
    type: "item-added",
    key,
    content: {
      kind: "tool",
      tool: { kind: "edit", changes, changesOmitted: 0 },
      status,
      duration: 1,
    },
  });
  h.clock.advance(1000);
}

const temporary = (name: string) => join(tmpdir(), name);

test("a thread without a changed file resolves itself", async () => {
  const h = setup();
  const { id, session } = await thread(h);
  expect(await close(h, session, false)).toEqual(resolves);
  await h.end(session, "391");
  expect(await stateOf(h, id)).toBe("resolved");
});

test("a thread that changed a file stays open, also after an earlier no", async () => {
  const h = setup();
  const { id, chief, session } = await thread(h);
  expect(await close(h, session, false)).toEqual(resolves);
  expect(await close(h, session, true)).toEqual(open);
  await h.end(session, "The file is there.");
  expect(await stateOf(h, id)).toBe("idle");
  expect(h.sessions.fetch({ session }).items).not.toContainEqual(
    expect.objectContaining({ kind: "notice", text: resolvedItselfNotice }),
  );
  await h.wake(newsQuietMs);
  const told = h.agentOf(chief).turns.at(-1)!;
  expect(told).toContain("The file is there.");
  expect(told).not.toContain("resolved itself");
});

test("a call that says nothing of files asks for that, and takes back an earlier one", async () => {
  const h = setup();
  const { id, session } = await thread(h);
  await close(h, session, false);
  const { resolves: when, note } = await close(h, session);
  expect(when).toBe(false);
  expect(note).toContain("Call mission_close again with changedFiles");
  await h.end(session, "Counted.");
  expect(await stateOf(h, id)).toBe("idle");
});

const made: Record<string, (h: Harness, session: string) => unknown> = {
  "a finished edit": (h, session) => edit(h, session, ["/srv/api/cap.txt"]),
  "an edit of a file here and a temporary one": (h, session) =>
    edit(h, session, [temporary("a.txt"), "/srv/api/cap.txt"]),
  "an edit with a relative path": (h, session) => edit(h, session, ["cap.txt"]),
  "a page": (h, session) => h.result("show_page", { title: "Basket", html: "<p>Hat</p>" }, session),
  "a proof": async (h, session) => {
    const { page } = await h.result<{ page: string }>(
      "show_page",
      { title: "Basket", html: "<p>Hat</p>" },
      session,
    );
    const proof = { title: "The basket", recommend: "Take it.", page };
    expect(await h.call("show_proof", proof, session)).toEqual({ text: "Shown." });
    h.db.prepare("DELETE FROM timeline_items WHERE json_extract(body, '$.kind')='page'").run();
  },
};

function temporaryFolder() {
  const folder = mkdtempSync(temporary("ws-left-to-see-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  return folder;
}

test.each(Object.keys(made))("%s keeps the thread open, whatever its agent says", async (name) => {
  const h = setup({ dataDir: temporaryFolder() });
  const { id, session } = await thread(h);
  await made[name]!(h, session);
  expect(await close(h, session, false)).toEqual(open);
  await h.end(session, "Done.");
  expect(await stateOf(h, id)).toBe("idle");
});

test("what comes after the call counts, and so does an earlier turn", async () => {
  const h = setup();
  const { id, session, thread: part, chief } = await thread(h);
  expect(await close(h, session, false)).toEqual(resolves);
  edit(h, session, ["/srv/api/cap.txt"]);
  await h.end(session, "Done.");
  expect(await stateOf(h, id)).toBe("idle");
  await h.result("mission_follow_up", { thread: part, text: "How many hats?" }, chief);
  await settle();
  expect(await close(h, session, false)).toEqual(open);
  await h.end(session, "Two.");
  expect(await stateOf(h, id)).toBe("idle");
});

const nothing: Record<string, (h: Harness, session: string) => void> = {
  "an edit in the temporary folder": (h, session) =>
    edit(h, session, [temporary("a.txt"), temporary("deep/b.txt")]),
  "an edit that failed": (h, session) => edit(h, session, ["/srv/api/cap.txt"], "failed"),
  "an edit that was refused": (h, session) => edit(h, session, ["/srv/api/cap.txt"], "declined"),
};

test.each(Object.keys(nothing))("%s leaves nothing to see", async (name) => {
  const h = setup();
  const { id, session } = await thread(h);
  nothing[name]!(h, session);
  expect(await close(h, session, false)).toEqual(resolves);
  await h.end(session, "Done.");
  expect(await stateOf(h, id)).toBe("resolved");
});

test("a folder that lies in the temporary one itself is no temporary place", async () => {
  const folder = temporaryFolder();
  const h = setup({ folder });
  const { session } = await thread(h);
  edit(h, session, [join(folder, "cap.txt")]);
  expect(await close(h, session, false)).toEqual(open);
});

test("a project with an end is reached after its open threads are resolved", async () => {
  const h = setup();
  const { id, chief, session, thread: part } = await thread(h, { endless: false });
  await close(h, session, true);
  await h.end(session, "The shop is there.");
  await h.wake(newsQuietMs);
  const reach = () => h.call("mission_reached", { how: "I ordered a hat" }, chief);
  expect(await reach()).toMatchObject({ error: expect.stringContaining("1 of 1 parts") });
  await h.result("mission_resolve", { threads: [part], resolved: true }, chief);
  expect(await reach()).toHaveProperty("text");
  expect((await h.ask("missions.get", { id })).mission.state).toBe("reached");
});
