import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { databaseFileName } from "../apps/server/src/database.ts";
import { FakeTools, sinkVariable } from "../apps/server/src/fake-tool-scripts.ts";
import { inTransaction } from "../apps/server/src/session-store.ts";
import type { ProtocolClient } from "../apps/server/src/test-support.ts";
import { FakeSink } from "../apps/server/src/tools/test-sink.ts";
import {
  missionPartStates,
  type MissionPartState,
  type TimelineItem,
} from "../packages/protocol/src/index.ts";
import { answerOf, outputOf, prose, titleOf } from "./large-project-texts.ts";
import {
  connectTo,
  endOfTurn,
  eventAfter,
  startServer,
  stopServer,
  type Computer,
} from "./speed-support.ts";

export interface ProjectSize {
  /** How many parts are in each state. One that is not `next` has a session. */
  parts: Readonly<Record<MissionPartState, number>>;
  /** The items in the chat of the coordinator. */
  chat: number;
  /** The items in each session of a part. */
  partItems: number;
  decisions: number;
  /** The sessions that do not belong to the project, with two items each. */
  otherSessions: number;
}

export const fullSize: ProjectSize = {
  parts: { working: 16, checking: 4, next: 10, done: 170 },
  chat: 1000,
  partItems: 60,
  decisions: 500,
  otherSessions: 1000,
};

export const memoryFiles = 10;
const otherFolders = 10;
const otherItems = 2;
const mostAtOnce = 16;

const minute = 60_000;
const day = 24 * 60 * minute;
const projectDays = 60;

const agent = { agent: "fake", model: null, thinkingLevel: null };

export interface LargeProject extends Computer {
  mission: string;
  title: string;
  /** The coordinator's session. */
  chat: string;
  /** The folder in which the coordinator works. */
  folder: string;
  size: ProjectSize;
  /** The sessions of the parts, by the state of the part. */
  sessions: Readonly<Record<MissionPartState, readonly string[]>>;
  /** The titles of the parts, in the same order. */
  titles: Readonly<Record<MissionPartState, readonly string[]>>;
  /** The titles of the sessions outside the project, the newest first. */
  others: readonly string[];
}

/** What the server wrote itself, from which the rest is copied. */
interface Written {
  mission: string;
  chat: string;
  part: string;
  other: string;
  /** The ids of the folders outside the project. */
  folders: readonly string[];
}

const pathsOf = (root: string) => ({
  home: join(root, "home"),
  dataDir: join(root, "made"),
  own: join(root, "garden"),
  others: Array.from({ length: otherFolders }, (_, index) => join(root, `folder-${index + 1}`)),
});

async function endTurn(app: ProtocolClient, from: number, session: string): Promise<void> {
  await eventAfter(app, from, endOfTurn(session), "the turn to end");
  await app.client.call("sessions.markRead", { session });
}

async function callTool<T>(tools: FakeTools, name: string, input: object): Promise<T> {
  const outcome = await tools.call(name, { ...input });
  if (outcome.kind === "failed" || outcome.isError)
    throw new Error(`The coordinator could not use ${name}: ${outcome.text}`);
  return JSON.parse(outcome.text) as T;
}

/** What the coordinator writes itself: one of each kind, and what stays open for the person. */
async function coordinate(tools: FakeTools): Promise<string> {
  const { parts } = await callTool<{ parts: { id: string }[] }>(tools, "mission_part", {
    parts: [{ title: titleOf(0), detail: prose(0, 3) }],
  });
  const part = parts[0]!.id;
  await callTool(tools, "mission_decide", { what: prose(0, 1), differs: false, part });
  const { session } = await callTool<{ session: { id: string } }>(tools, "mission_start_session", {
    part,
    text: prose(1, 2),
  });
  await callTool(tools, "mission_ask", {
    kind: "question",
    text: "Which month should the calendar open with?",
    choices: ["The one of today", "March"],
    blocks: true,
  });
  await callTool(tools, "mission_ask", {
    kind: "look",
    text: "Look at the new map of the beds",
    part,
    session: session.id,
  });
  await (await tools.client()).close();
  return session.id;
}

/** Lets the server make its own database, with one row of everything that is copied later. */
async function writeFirst(
  checkout: string,
  root: string,
  computer: Computer,
  title: string,
): Promise<Written> {
  const { own, others } = pathsOf(root);
  for (const folder of [own, ...others]) mkdirSync(folder);
  const sink = await FakeSink.open(join(root, "sink.sock"));
  try {
    const server = await startServer(checkout, "sessions", computer, { [sinkVariable]: sink.path });
    const app = await connectTo(computer);
    const { client } = app;
    await client.call("directory.subscribe", {});
    const folders: string[] = [];
    for (const path of [own, ...others]) {
      const { project } = await client.call("projects.add", { path });
      await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
      folders.push(project.id);
    }
    const [garden, ...outside] = folders as [string, ...string[]];

    let from = app.events.length;
    const { mission } = await client.call("missions.create", {
      title,
      icon: "🌻",
      goal: `Everybody in the street can plan a garden with it.\n\n${prose(3, 8)}`,
      folders: [garden],
      coordinator: agent,
      worker: agent,
      maxSessions: mostAtOnce,
    });
    const chat = mission.session!;
    await endTurn(app, from, chat);
    for (let file = 0; file < memoryFiles; file++)
      await client.call("missions.writeFile", {
        id: mission.id,
        name: file === 0 ? "index.md" : `notes-${file}.md`,
        text: file === 0 ? prose(0, 12) : prose(file, 10 + 6 * file),
      });

    from = app.events.length;
    const { url, token } = sink.toolsMessages()[0]!;
    const part = await coordinate(new FakeTools({ url, token }));
    await endTurn(app, from, part);

    from = app.events.length;
    const { session: other } = await client.call("sessions.start", {
      project: outside[0]!,
      agent: agent.agent,
    });
    await client.call("sessions.send", { session: other.id, text: "folder" });
    await endTurn(app, from, other.id);
    app.close();
    await stopServer(server);
    return { mission: mission.id, chat, part, other: other.id, folders: outside };
  } finally {
    await sink.close();
  }
}

type Row = Record<string, SQLInputValue>;

/** Writes a row with every column that its table has now. One with the same key is changed. */
function rowWriter(db: DatabaseSync, table: string) {
  const columns = db
    .prepare("SELECT name FROM pragma_table_info(?)")
    .all(table)
    .map(({ name }) => String(name));
  const names = columns.map((name) => `"${name}"`);
  const insert = db.prepare(
    `INSERT INTO "${table}" (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})
    ON CONFLICT DO UPDATE SET ${names.map((name) => `${name} = excluded.${name}`).join(", ")}`,
  );
  return (copied: Row, changes: Row): void => {
    for (const name of Object.keys(changes))
      if (!columns.includes(name)) throw new Error(`The table ${table} has no column ${name}`);
    const row = { ...copied, ...changes };
    insert.run(...columns.map((name) => row[name]!));
  };
}

/** An id that looks like those of the server and is the same each time. */
function idOf(name: string): string {
  const hex = createHash("sha256").update(name).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join("-");
}

const shortIdOf = (name: string) =>
  createHash("sha256").update(name).digest("base64url").replaceAll("_", "-").slice(0, 22);

/**
 * How old something is, from 0 for the newest. The newest tenth is of the last half hour, so that
 * how much is "of today" does not depend on the hour. The rest is a day old or more.
 */
function ageOf(index: number, count: number, days = projectDays): number {
  const recent = Math.ceil(count / 10);
  if (index < recent) return Math.round(minute + (index * 28 * minute) / recent);
  return Math.round(day + ((index - recent) * (days - 1) * day) / Math.max(1, count - recent));
}

type Draft = Record<string, unknown>;

/** The first item of each kind that the server wrote for a session. */
function itemsOf(db: DatabaseSync, session: string) {
  const row = db.prepare("SELECT * FROM timeline_items WHERE session_id = ? LIMIT 1").get(session)!;
  const bodies = db
    .prepare("SELECT body FROM timeline_items WHERE session_id = ? ORDER BY seq")
    .all(session)
    .map(({ body }) => JSON.parse(String(body)) as TimelineItem);
  const first = (kind: string, tool?: string): Draft => {
    const item = bodies.find(
      (body) => body.kind === kind && (body.kind !== "tool" || body.tool.kind === tool),
    );
    if (!item) throw new Error(`The test agent wrote no ${tool ?? kind}`);
    return { ...item };
  };
  return { row, first };
}

type FirstItem = ReturnType<typeof itemsOf>["first"];

function toolItem(first: FirstItem, kind: string, changes: object = {}): Draft {
  const item = first("tool", kind);
  return { ...item, tool: { ...(item.tool as object), ...changes } };
}

const commandItem = (first: FirstItem, index: number) =>
  toolItem(first, "command", {
    command: `pnpm test season-${index % 12}`,
    output: outputOf(index),
  });

/** Ten items make a turn of a part: a message, some work, and an answer. */
function partItem(first: FirstItem, index: number, turn: number): Draft {
  switch (index % 10) {
    case 0:
      return { ...first("user"), text: prose(turn, 3) };
    case 1:
      return { ...first("thinking"), text: prose(turn + 2, 4) };
    case 2:
    case 7:
      return commandItem(first, turn);
    case 3:
      return toolItem(first, "read");
    case 5:
      return toolItem(first, "edit");
    case 6:
      return toolItem(first, "search");
    default:
      return { ...first("agent"), text: answerOf(turn) };
  }
}

/** Five items make a turn of the chat, which news or, each fourth time, the person begins. */
function chatItem(first: FirstItem, person: Draft, index: number): Draft {
  const round = Math.floor(index / 5);
  switch (index % 5) {
    case 0:
      return round % 4 === 3
        ? { ...person, text: prose(index, 1 + (round % 3)) }
        : {
            ...first("user"),
            text: prose(index, 5),
            ...(index > 0 && {
              news: { reported: 1 + (round % 3), merged: round % 2, decided: 1 },
            }),
          };
    case 1:
      return { ...first("thinking"), text: prose(index, 3) };
    case 2:
      return commandItem(first, index);
    case 3:
      return toolItem(first, "other");
    default:
      return { ...first("agent"), text: answerOf(index) };
  }
}

/** Fills the database of a server that does not run with the rest of the project. */
function fill(
  db: DatabaseSync,
  written: Written,
  size: ProjectSize,
  now: number,
): Pick<LargeProject, "sessions" | "titles" | "others"> {
  const rowOf = (table: string, key: string, value: string) =>
    db.prepare(`SELECT * FROM ${table} WHERE ${key} = ?`).get(value) as Row;
  const chatItems = itemsOf(db, written.chat);
  const partItems = itemsOf(db, written.part);
  const plainItems = itemsOf(db, written.other);
  const partSession = rowOf("sessions", "id", written.part);
  const plainSession = rowOf("sessions", "id", written.other);
  const member = rowOf("mission_sessions", "session", written.part);
  const part = rowOf("mission_parts", "mission", written.mission);
  const firstPart = part.id as string;
  const decision = rowOf("mission_decisions", "mission", written.mission);
  const write = {
    sessions: rowWriter(db, "sessions"),
    items: rowWriter(db, "timeline_items"),
    members: rowWriter(db, "mission_sessions"),
    parts: rowWriter(db, "mission_parts"),
    decisions: rowWriter(db, "mission_decisions"),
  };
  db.exec("DELETE FROM timeline_items");
  db.exec("DELETE FROM mission_news");

  const writeItems = (
    session: string,
    count: number,
    timeOf: (index: number) => number,
    copied: Row,
    draft: (index: number) => Draft,
  ) => {
    for (let index = 0; index < count; index++) {
      const place = { id: idOf(`${session}/${index}`), seq: index + 1, rev: index + 1 };
      const body = { ...draft(index), ...place, time: timeOf(index) };
      write.items(copied, { ...place, session_id: session, open: 0, body: JSON.stringify(body) });
    }
  };
  const writeSession = (
    copied: Row,
    {
      id,
      title,
      items,
      lasted,
      age,
    }: Record<"id" | "title", string> & Record<"items" | "lasted" | "age", number>,
    changes: Row = {},
  ) =>
    write.sessions(copied, {
      ...changes,
      id,
      title,
      state: "done",
      seq: items,
      created: now - age - lasted,
      last_activity: now - age,
      agent_reference: `fake-${createHash("sha256").update(id).digest("hex")}`,
    });

  const last = size.chat - 1;
  writeItems(
    written.chat,
    size.chat,
    (index) => now - ageOf(last - index, size.chat),
    chatItems.row,
    (index) =>
      index === last
        ? { ...chatItems.first("agent"), text: answerOf(index) }
        : chatItem(chatItems.first, plainItems.first("user"), index),
  );
  const chatRow = rowOf("sessions", "id", written.chat);
  writeSession(chatRow, {
    id: written.chat,
    title: chatRow.title as string,
    items: size.chat,
    lasted: projectDays * day,
    age: ageOf(0, size.chat),
  });

  const byState = () =>
    Object.fromEntries(missionPartStates.map((state): [string, string[]] => [state, []])) as Record<
      MissionPartState,
      string[]
    >;
  const sessions = byState();
  const titles = byState();
  const order: MissionPartState[] = ["done", "checking", "working", "next"];
  const states = order.flatMap((state) => Array.from({ length: size.parts[state] }, () => state));
  const partLasted = 2 * 60 * minute;
  for (const [index, state] of states.entries()) {
    const age = ageOf(states.length - 1 - index, states.length);
    const id = index === 0 ? firstPart : shortIdOf(`part ${index}`);
    write.parts(part, {
      id,
      position: index + 1,
      title: titleOf(index),
      detail: prose(index, 2 + (index % 4)),
      state,
      note: state === "done" || index % 3 === 0 ? "" : "Testing it with a large garden",
      updated: now - age,
    });
    titles[state].push(titleOf(index));
    if (state === "next") continue;
    const session = index === 0 ? written.part : idOf(`session of part ${index}`);
    sessions[state].push(session);
    writeSession(partSession, {
      id: session,
      title: titleOf(index),
      items: size.partItems,
      lasted: partLasted,
      age,
    });
    write.members(member, { session, part: id, state: "done" });
    const end = size.partItems - 1;
    writeItems(
      session,
      size.partItems,
      (item) => now - age - Math.round(((end - item) * partLasted) / size.partItems),
      partItems.row,
      (item) =>
        item === end
          ? { ...partItems.first("agent"), text: answerOf(index) }
          : partItem(partItems.first, item, index + item),
    );
  }

  for (let index = 0; index < size.decisions; index++)
    write.decisions(decision, {
      id: index === 0 ? decision.id! : shortIdOf(`decision ${index}`),
      what: prose(index, 1 + (index % 2)),
      instead: index % 3 === 0 ? prose(index + 1, 1) : "",
      undo: index % 4 === 0 ? prose(index + 2, 1) : "",
      differs: Number(index % 40 === 0),
      part: index % 2 === 0 ? firstPart : null,
      at: now - ageOf(index, size.decisions),
    });
  const seen = now - 2 * day;
  db.prepare("UPDATE missions SET created = ?, seen_at = ?, told_at = ?, updated = ?").run(
    now - (projectDays + 1) * day,
    seen,
    now,
    now,
  );
  db.prepare("UPDATE mission_asks SET at = at - ?").run(20 * minute);
  db.prepare("UPDATE mission_files SET updated = updated - length(text) * ?").run(10 * minute);

  const others: string[] = [];
  for (let index = 0; index < size.otherSessions; index++) {
    const id = index === 0 ? written.other : idOf(`other session ${index}`);
    const age = ageOf(index, size.otherSessions, 90);
    const title = titleOf(states.length + index);
    others.push(title);
    writeSession(
      plainSession,
      { id, title, items: otherItems, lasted: 3 * minute, age },
      { project_id: written.folders[index % written.folders.length]! },
    );
    writeItems(
      id,
      otherItems,
      (item) => now - age - (otherItems - 1 - item) * minute,
      plainItems.row,
      (item) =>
        item === 0
          ? { ...plainItems.first("user"), text: prose(index, 2) }
          : { ...plainItems.first("agent"), text: answerOf(index) },
    );
  }
  return { sessions, titles, others };
}

/**
 * Makes a server's data folder in `root`, with a project as large as `size` in it and no server
 * running. Everything in it is at rest. A copy of the data folder works as well as the folder itself,
 * as long as `root` is there.
 */
export async function makeLargeProject(
  checkout: string,
  root: string,
  size: ProjectSize = fullSize,
): Promise<LargeProject> {
  const { home, dataDir, own } = pathsOf(root);
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const title = "A garden for the whole street";
  const written = await writeFirst(checkout, root, { home, dataDir }, title);
  const db = new DatabaseSync(join(dataDir, databaseFileName));
  try {
    const rest = inTransaction(db, () => fill(db, written, size, Date.now()));
    return {
      home,
      dataDir,
      folder: own,
      title,
      size,
      mission: written.mission,
      chat: written.chat,
      ...rest,
    };
  } finally {
    db.close();
  }
}
