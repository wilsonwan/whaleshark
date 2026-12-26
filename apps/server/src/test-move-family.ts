import type { DatabaseSync } from "node:sqlite";
import { AttachmentStore } from "./attachments/store.ts";
import { SessionStore } from "./session-store.ts";
import { write } from "./git-test-support.ts";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { timelineItemSchema, type ItemContent } from "@whaleshark/protocol";
import { expect } from "vite-plus/test";

export function addMoveFamily(a: { db: DatabaseSync; dataDir: string }, project: string) {
  const session = "first";
  const store = new SessionStore(a.db);
  function addItem(id: string, seq: number, content: ItemContent, owner = session) {
    const item = { ...content, id, seq, rev: seq, time: seq };
    store.insertItem(owner, { id, seq, rev: seq, open: false, body: JSON.stringify(item) });
    a.db.prepare("UPDATE sessions SET seq=? WHERE id=?").run(seq, owner);
  }

  const files = new AttachmentStore(a.db);
  const attachment = {
    id: "old",
    name: "photo.png",
    size: 8,
    kind: "image" as const,
    mediaType: "image/png" as const,
  };
  const png = Buffer.from("89504e470d0a1a0a", "hex");
  for (const id of ["old", "queued"]) {
    files.insert({ ...attachment, id, file: "photo.png", since: 1 });
    write(a.dataDir, "attachments/" + id + "/photo.png", png);
  }
  files.send(["old"], Date.now());
  addItem("picture", 2, { kind: "user", text: "See this", attachments: [attachment] });
  store.restoreEntry(
    session,
    { id: "next", revision: 2, at: 1, text: "queue", kind: "follow-up" },
    ["next"],
  );
  files.queue(["queued"], session, "next", 2);
  a.db
    .exec(`INSERT INTO pages (id,session_id,title,size,file,created_at,updated_at,removed,version) VALUES ('visual','first','Demo',4,'now',1,2,0,2);
    INSERT INTO page_versions(page_id,version,title,size,file,created_at) VALUES('visual',1,'Before',3,'then',1);
    `);
  a.db
    .prepare(
      `INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,parent_id) VALUES('child',?,'fake','Helper','done',1,2,1,'first')`,
    )
    .run(project);
  write(a.dataDir, "pages/now", "demo");
  write(a.dataDir, "pages/then", "old");
  addItem("page", 3, {
    kind: "page",
    page: "visual",
    title: "Demo",
    size: 4,
    version: 2,
    versions: 2,
    removed: false,
  });
  addItem("shown", 4, {
    kind: "proof",
    proof: "shown",
    title: "Picture",
    advice: "Keep it",
    state: "ready",
    shows: { kind: "picture" },
  });
  write(a.dataDir, "proofs/first/shown/picture", png);
  addItem(
    "child-msg",
    1,
    { kind: "agent", model: null, author: "Helper", text: "Finished", streaming: false },
    "child",
  );
  addItem("run", 5, {
    kind: "subagent",
    name: null,
    description: "Review",
    status: "done",
    progress: null,
    result: "Passed",
    resultCut: false,
    duration: 1,
    depth: 1,
  });
  store.linkRun(session, "run", "child");
  return { attachment, png };
}

export function seedMoveSession(db: DatabaseSync, project: string) {
  const session = "first";
  db.prepare(
    "INSERT INTO sessions(id,project_id,agent,title,state,created,last_activity,seq,agent_reference,mode) VALUES('first',?,'fake','Old title','idle',1,2,1,'private-reference','accept-edits')",
  ).run(project);
  new SessionStore(db).insertItem(session, {
    id: "msg",
    seq: 1,
    rev: 1,
    open: false,
    body: JSON.stringify({ id: "msg", seq: 1, rev: 1, time: 1, kind: "user", text: "Keep going" }),
  });
}
export function checkMoveFamily(b: { db: DatabaseSync; dataDir: string }, id: string, png: Buffer) {
  const imported = new SessionStore(b.db);
  const child = imported.runChild(id, "run")!;
  expect(child).not.toBe("child");
  expect(imported.session(child)?.parent).toBe(id);
  expect(imported.item(child, "child-msg")?.body).toContain("Finished");
  expect(imported.entryText(id, "next")).toBe("queue");
  expect(imported.queue(id)).toMatchObject([{ id: "next", revision: 2, kind: "held" }]);
  expect(new AttachmentStore(b.db).ofEntry(id, "next")).toMatchObject([{ name: "photo.png" }]);
  const item = timelineItemSchema.parse(JSON.parse(imported.item(id, "picture")!.body));
  if (item.kind !== "user") throw new Error();
  const picture = item.attachments![0].id;
  expect(picture).not.toBe("old");
  expect(readFileSync(join(b.dataDir, "attachments", picture, "photo.png"))).toEqual(png);
  expect(readFileSync(join(b.dataDir, "proofs", id, "shown/picture"))).toEqual(png);
  const page = b.db.prepare("SELECT * FROM pages WHERE session_id=?").get(id)!;
  expect(page.id).not.toBe("visual");
  expect(imported.item(id, "page")?.body).toContain(page.id);
  expect(readFileSync(join(b.dataDir, "pages", String(page.file)), "utf8")).toBe("demo");
  const prior = b.db.prepare("SELECT * FROM page_versions WHERE page_id=?").get(page.id)!;
  expect(readFileSync(join(b.dataDir, "pages", String(prior.file)), "utf8")).toBe("old");
}
