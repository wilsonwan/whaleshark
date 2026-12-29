import { cpSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { killStartedServers, temporaryFolder } from "../apps/server/src/test-support.ts";
import type { KnownEvent } from "../packages/protocol/src/index.ts";
import type { LargeProject } from "./large-project.ts";
import { bytesOf, type Amounts } from "./speed-amounts.ts";
import { median, type Times } from "./speed-comparison.ts";
import {
  connectTo,
  endOfTurn,
  eventAfter,
  isAnswer,
  readWholeSession,
  startServer,
  stopServer,
  timed,
  type Computer,
  type EndWork,
} from "./speed-support.ts";

const timesStarted = 3;
const timesOpened = 7;
const timesMade = 3;
const busyWrites = 20;
const writeEveryMs = 250;

export interface ProjectPlay {
  times: Times;
  amounts: Amounts;
}

/** A computer with a copy of the made project, which a play may change. */
export function copyOf({ home, dataDir }: Computer, root: string): Computer {
  const copy = { home, dataDir: join(root, "data") };
  cpSync(dataDir, copy.dataDir, { recursive: true });
  return copy;
}

function whenAll(sessions: readonly string[], ends: (event: KnownEvent) => string[]) {
  const left = new Set(sessions);
  return (event: KnownEvent) => {
    for (const session of ends(event)) left.delete(session);
    return left.size === 0;
  };
}

function whenAllEnded(sessions: readonly string[]) {
  const each = sessions.map((session) => ({ session, isOver: endOfTurn(session) }));
  return whenAll(sessions, (event) =>
    each.flatMap(({ session, isOver }) => (isOver(event) ? session : [])),
  );
}

const whenAllWork = (sessions: readonly string[]) =>
  whenAll(sessions, (event) =>
    event.name === "directory.changed"
      ? event.data.entities.flatMap((entity) =>
          entity.kind === "session" && entity.data.state === "working" ? entity.id : [],
        )
      : [],
  );

/**
 * Lets the test agent stream for a minute in each session of a working part, and resolves once all
 * do and the coordinator rests. The first message after a start has the goal of the project in front
 * of it, so its first word cannot name what the test agent plays. The second can.
 */
export async function makeBusy(
  computer: Computer,
  { chat, sessions: { working } }: LargeProject,
): Promise<void> {
  const app = await connectTo(computer);
  try {
    const { client, events } = app;
    await client.call("directory.subscribe", {});
    const sendAll = (text: string) =>
      Promise.all(working.map((session) => client.call("sessions.send", { session, text })));
    let from = events.length;
    await Promise.all([
      sendAll("default"),
      eventAfter(app, from, whenAllEnded(working), "the first turns to end"),
      eventAfter(app, from, endOfTurn(chat), "the coordinator to hear of them and to rest"),
    ]);
    from = events.length;
    await Promise.all([
      sendAll("slow"),
      eventAfter(app, from, whenAllWork(working), "all sessions to work"),
    ]);
  } finally {
    app.close();
  }
}

const isNewer = (mission: string, updatedAt: number) => (event: KnownEvent) =>
  event.name === "directory.changed" &&
  event.data.entities.some(
    (entity) =>
      entity.kind === "mission" && entity.id === mission && entity.data.updatedAt > updatedAt,
  );

async function atRest(computer: Computer, project: LargeProject, ends: EndWork[]) {
  const lists: number[] = [];
  const read: number[] = [];
  const chat: number[] = [];
  const wholeChat: number[] = [];
  const part: number[] = [];
  let amounts: Amounts = {};
  for (let time = 0; time < timesOpened; time++) {
    const app = await connectTo(computer);
    ends.push(() => app.close());
    const { client } = app;
    const directory = await timed(() => client.call("directory.subscribe", {}));
    lists.push(directory.ms);
    const mission = await timed(() => client.call("missions.get", { id: project.mission }));
    read.push(mission.ms);
    chat.push((await timed(() => client.call("timeline.subscribe", { session: project.chat }))).ms);
    wholeChat.push((await timed(() => readWholeSession(app, project.chat))).ms);
    const { done } = project.sessions;
    const session = done[time % done.length]!;
    part.push((await timed(() => client.call("timeline.subscribe", { session }))).ms);
    app.close();
    amounts = {
      "the lists": { bytes: bytesOf(directory.value) },
      "the project": { bytes: bytesOf(mission.value) },
    };
  }
  return {
    times: {
      "read the lists": median(lists),
      "read the project": median(read),
      "open the chat": median(chat),
      "read all of the chat": median(wholeChat),
      "open a part": median(part),
    },
    amounts,
  };
}

async function makeProjects(computer: Computer, { folder }: LargeProject, ends: EndWork[]) {
  const app = await connectTo(computer);
  ends.push(() => app.close());
  const { entities } = await app.client.call("directory.subscribe", {});
  const own = entities.find(
    ({ kind, data }) => kind === "project" && "path" in data && data.path === folder,
  );
  const agent = { agent: "fake", model: null, thinkingLevel: null };
  const made: number[] = [];
  for (let time = 1; time <= timesMade; time++) {
    const from = app.events.length;
    const { ms, value } = await timed(() =>
      app.client.call("missions.create", {
        title: `A second garden, plan ${time}`,
        icon: "",
        goal: "The second garden has a plan for the spring.",
        folders: [own!.id],
        coordinator: agent,
        worker: agent,
      }),
    );
    made.push(ms);
    await eventAfter(app, from, endOfTurn(value.mission.session!), "the new project to rest");
  }
  app.close();
  return median(made);
}

async function whileBusy(computer: Computer, project: LargeProject, ends: EndWork[]) {
  const { mission: id, chat, sessions } = project;
  const app = await connectTo(computer);
  ends.push(() => app.close());
  const { client, events } = app;
  await client.call("directory.subscribe", {});
  await client.call("timeline.subscribe", { session: chat });
  await client.call("timeline.subscribe", { session: sessions.working[0]! });
  await makeBusy(computer, project);

  const reads: number[] = [];
  const changes: number[] = [];
  let { mission } = await client.call("missions.get", { id });
  const from = events.length;
  const begin = performance.now();
  for (let time = 1; time <= busyWrites; time++) {
    const before = events.length;
    const start = performance.now();
    const [ms] = await Promise.all([
      eventAfter(app, before, isNewer(id, mission.updatedAt), "the project to change").then(
        () => performance.now() - start,
      ),
      client.call("missions.writeFile", {
        id,
        name: "today.md",
        text: `Written ${time} times today.`,
      }),
    ]);
    changes.push(ms);
    const read = await timed(() => client.call("missions.get", { id }));
    reads.push(read.ms);
    ({ mission } = read.value);
    await sleep(Math.max(0, begin + time * writeEveryMs - performance.now()));
  }
  const sent = events.slice(from);

  const asked = events.length;
  const answer = await timed(() =>
    Promise.all([
      eventAfter(app, asked, isAnswer(chat), "the first answer in the chat"),
      client.call("sessions.send", { session: chat, text: "default" }),
    ]),
  );
  app.close();
  return {
    times: {
      "read the project, while 16 work": median(reads),
      "a change arrives, while 16 work": median(changes),
      "first answer in the chat, while 16 work": answer.ms,
    },
    amounts: {
      "events in 5 busy seconds": {
        events: sent.length,
        bytes: sent.reduce((sum, event) => sum + bytesOf(event), 0),
      },
    },
  };
}

/** Plays the scenario of a large project once with a copy of it, and times it. */
export async function playProject(checkout: string, project: LargeProject): Promise<ProjectPlay> {
  const { path: root, remove } = await temporaryFolder();
  const ends: EndWork[] = [];
  try {
    const computer = copyOf(project, root);
    const started: number[] = [];
    for (let time = 1; time <= timesStarted; time++) {
      const { ms, value } = await timed(() => startServer(checkout, "sessions", computer));
      started.push(ms);
      if (time < timesStarted) await stopServer(value);
    }
    const rest = await atRest(computer, project, ends);
    const made = await makeProjects(computer, project, ends);
    const busy = await whileBusy(computer, project, ends);
    return {
      times: {
        "start, with a large project": median(started),
        ...rest.times,
        "make a project": made,
        ...busy.times,
      },
      amounts: { ...rest.amounts, ...busy.amounts },
    };
  } finally {
    for (const end of ends.reverse()) await end();
    killStartedServers();
    await remove();
  }
}
