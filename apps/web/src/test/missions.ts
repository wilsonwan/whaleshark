import {
  defaultMissionNotices,
  type MissionAsk,
  type MissionDecision,
  type MissionPart,
} from "@whaleshark/protocol";
import { createMockSource, type MockOptions } from "./app";
import { sampleLibrary, type Session } from "../sessions";
import type { Request } from "../requests";
import { approvalRequest, questionRequest } from "./requests";
import { type ItemDraft, needing, openItem, project, session } from "./sessions";

type MockMission = NonNullable<MockOptions["missions"]>[number];

const minute = 60_000;
const day = 24 * 60 * minute;
const idOf = (name: string) => name.padEnd(22, "_");

export const missionId = idOf("friends");
export const ruleChangeId = idOf("change");
const inMission = (part?: string) => ({
  mission: { id: missionId, ...(part !== undefined && { part: idOf(part) }) },
});

/** Makes parts that changed last at this time. */
const partsOf =
  (updatedAt: number) =>
  (id: string, title: string, state: string, fields: Partial<MissionPart> = {}): MissionPart => ({
    id: idOf(id),
    title,
    detail: "",
    state,
    note: "",
    session: null,
    pullRequests: [],
    updatedAt,
    ...fields,
  });

const decisionsOf =
  (at: number) =>
  (id: string, what: string, fields: Partial<MissionDecision> = {}): MissionDecision => ({
    id: idOf(id),
    what,
    instead: "",
    undo: "",
    differs: false,
    part: null,
    at,
    ...fields,
  });

/** A project at noon of a day, with one permission and one result that wait for the person. */
export function friends(now = Date.now()) {
  const ago = (minutes: number) => now - minutes * minute;
  const part = partsOf(ago(60));
  const decision = decisionsOf(ago(90));
  const asked = approvalRequest("certificate", {
    reason:
      "The installer is tested as a signed app, which needs the certificate on this computer.",
    subject: { kind: "command", command: "certutil -addstore TrustedPeople test-certificate.cer" },
  });
  const sessions: Session[] = [
    session("chat", {
      title: "First release for friends",
      state: "done",
      ...inMission(),
      created: ago(3000),
    }),
    session("pairing", { title: "Pairing a phone", state: "done", ...inMission("pairing") }),
    needing(
      "windows",
      "approval",
      ago(6),
      { title: "Windows installer", ...inMission("windows") },
      asked,
    ),
    session("laptop", {
      title: "Laptop between two networks",
      state: "working",
      workingSince: ago(24),
      ...inMission("laptop"),
    }),
    session("invite", { title: "Invite a friend by link", state: "done", ...inMission("invite") }),
    session("mine", { title: "Tidy the settings page", state: "done" }),
  ];
  const thread = (id: string, title: string) => ({ id: idOf(id), session: id, title });
  const turn = { model: null, effort: null };
  const chat: ItemDraft[] = [
    { id: "y1", kind: "user", text: "Start with the hub.", turn, time: now - day },
    {
      id: "y2",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: "The hub comes first, then the installers.",
      streaming: false,
      time: now - day + minute,
    },
    {
      id: "y3",
      kind: "threads",
      act: "started",
      threads: [
        thread("windows", "Windows installer"),
        thread("laptop", "Laptop between two networks"),
        thread("pairing", "Pairing a phone"),
      ],
      time: now - day + 2 * minute,
    },
    {
      id: "y4",
      kind: "user",
      text: "Add to the rules: ask me before a release.",
      turn,
      time: now - day + 5 * minute,
    },
    {
      id: "y5",
      kind: "notice",
      text: "The rules of the project were changed, as you asked. You can read and change them under Rules.",
      rules: {
        change: ruleChangeId,
        added: "- Ask before a release.",
        removed: "",
        undone: false,
      },
      time: now - day + 6 * minute,
    },
    {
      id: "y6",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: "The rules now say to ask you before a release.",
      streaming: false,
      time: now - day + 7 * minute,
    },
    { id: "t1", kind: "user", text: "How far is the hub?", turn, time: ago(50) },
    {
      id: "t2",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: "Joining works now, also for many computers at once. One part is left: a laptop that changes networks. I expect it this morning.",
      streaming: false,
      time: ago(49),
    },
    {
      id: "t3",
      kind: "user",
      automatic: "mission",
      news: {
        reported: 3,
        merged: 2,
        decided: 1,
        threads: [
          { id: idOf("done1"), session: null, title: "Join with many computers" },
          thread("pairing", "Pairing a phone"),
        ],
      },
      text: "“Join with many computers” ended its turn:\nMerged, and 200 computers joined in 4 seconds.",
      time: ago(20),
    },
    {
      id: "t4",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: "The new pairing on the phone is ready. I went through it on an emulator and recorded it. I recommend to take it: it needs two taps less than before.",
      streaming: false,
      time: ago(19),
    },
    {
      id: "t5",
      kind: "threads",
      act: "started",
      threads: [thread("invite", "Invite a friend by link")],
      time: ago(18),
    },
    {
      id: "t6",
      kind: "threads",
      act: "sent",
      threads: [thread("laptop", "Laptop between two networks")],
      time: ago(17),
    },
  ] as ItemDraft[];
  const pairing: ItemDraft[] = [
    {
      id: "card",
      kind: "proof",
      proof: "card",
      title: "Pairing a phone",
      advice: "Take it: it needs two taps less than before.",
      shows: { kind: "comparison" },
      state: "ready",
      time: ago(20),
    },
  ];
  const done = [
    "Join the hub with a code",
    "Join with many computers",
    "Leave the hub",
    "Installer for Linux",
    "Installer for macOS",
    "Update by itself",
    "Icons of the installers",
    "First start without an account",
    "Report a problem",
    "Notes of a release",
    "Names of computers",
    "Move a session",
    "Find a session",
    "Colours in the dark",
  ];
  const mission: MockMission = {
    mission: {
      id: missionId,
      title: "First release for friends",
      icon: "🌱",
      goal: "Three friends use it every day without help from me",
      endless: false,
      folders: ["p1"],
      coordinator: { agent: "sample-ready", model: null, thinkingLevel: null },
      worker: { agent: "sample-ready", model: null, thinkingLevel: null },
      maxSessions: 4,
      notify: defaultMissionNotices,
      rules: "- Decide by yourself and write the decision down.\n- Ask before a release.",
      state: "working",
      reached: null,
      session: "chat",
      seenAt: ago(200),
      createdAt: now - 3 * day,
      updatedAt: ago(1),
      archivedAt: null,
    },
    parts: [
      part("pairing", "Pairing a phone", "done", { session: "pairing" }),
      part("windows", "Windows installer", "working", { session: "windows" }),
      part("laptop", "Laptop between two networks", "working", {
        session: "laptop",
        note: "Testing",
      }),
      part("invite", "Invite a friend by link", "checking", { session: "invite" }),
      part("guide", "First-run guide on the phone", "next"),
      part("clean", "Try it on a clean computer", "next"),
      ...done.slice(0, 13).map((title, index) =>
        part(`done${index}`, title, "done", {
          pullRequests: [{ number: 200 + index, state: "merged" }],
          updatedAt: ago(100 + index),
        }),
      ),
    ],
    decisions: [
      decision("codes", "A code to join works for one hour", {
        instead: "One day, as the old codes did",
        undo: "Change one number and release again",
        differs: true,
      }),
      decision("words", "The button says “Join”", { at: ago(300) }),
      decision("log", "Reports leave out folder names", { at: ago(400) }),
    ],
    asks: [
      {
        id: idOf("look"),
        kind: "look",
        text: "Look at “Pairing a phone”",
        choices: [],
        blocks: false,
        part: idOf("pairing"),
        session: "pairing",
        item: "card",
        at: ago(19),
      },
    ],
    files: {
      "index.md": "- The hub is the first thing to finish.\n- More about signing: signing.md",
      "signing.md": "The test certificate lasts until March.",
    },
    needsYou: 2,
    library: sampleLibrary(now, {
      thread: { id: idOf("pairing"), title: "Pairing a phone" },
      session: "pairing",
    }),
    ruleChanges: {
      [ruleChangeId]: {
        before: "- Decide by yourself and write the decision down.",
        after: "- Decide by yourself and write the decision down.\n- Ask before a release.",
      },
    },
  };
  return {
    sample: {
      projects: [project("p1", "whale"), project("p2", "website")],
      sessions,
      timelines: { chat, pairing, windows: [openItem(asked, ago(6))] },
    },
    mission,
  };
}

/**
 * The same project with four more threads: one that asks something, one at rest, a pinned one, and
 * one at rest with an earlier session.
 */
export function busyFriends(now = Date.now()) {
  const { sample, mission } = friends(now);
  const ago = (minutes: number) => now - minutes * minute;
  const part = partsOf(ago(70));
  const rest = (
    id: string,
    title: string,
    thread: string,
    fields: Parameters<typeof session>[1] = {},
  ) => session(id, { title, state: "done", ...inMission(thread), created: ago(80), ...fields });
  const asked = questionRequest("sound");
  return {
    mission: {
      ...mission,
      parts: [
        ...mission.parts!,
        part("sound", "Sound of a call", "working", { session: "sound" }),
        part("names", "Short names for computers", "checking", { session: "names" }),
        part("star", "Star on the first page", "checking", { session: "star" }),
        part("tray", "Icon in the tray", "checking", { session: "tray" }),
      ],
    },
    sample: {
      ...sample,
      sessions: [
        ...sample.sessions,
        needing(
          "sound",
          "question",
          ago(4),
          { title: "Sound of a call", ...inMission("sound") },
          asked,
        ),
        rest("names", "Short names for computers", "names"),
        rest("star", "Star on the first page", "star", { pinnedAt: ago(30) }),
        rest("tray-first", "First icon in the tray", "tray", { created: ago(200) }),
        rest("tray", "Icon in the tray", "tray"),
      ],
      timelines: { ...sample.timelines, sound: [openItem(asked, ago(4))] },
    },
  };
}

/** What the thread "Choose the colours" asks. */
export const colourQuestion = {
  id: "colour",
  kind: "question",
  questions: [
    {
      header: null,
      text: "Which colour for the buttons?",
      multiple: false,
      written: true,
      options: [
        { label: "Blue (Recommended)", description: "As in the rest of the app" },
        { label: "Green", description: "Easier to see outside" },
        { label: "Orange", description: null },
      ],
    },
  ],
} satisfies Request;

/** The project of the friends with one more thread, which asks for something. */
export function friendsAsked(request: Request = colourQuestion, now = Date.now()) {
  const { sample, mission } = friends(now);
  const at = now - 3 * minute;
  const title = "Choose the colours";
  return {
    sample: {
      ...sample,
      sessions: [
        ...sample.sessions,
        needing("colours", request.kind, at, { title, ...inMission("colours") }, request),
      ],
      timelines: { ...sample.timelines, colours: [openItem(request, at)] },
    },
    mission: {
      ...mission,
      parts: [...mission.parts!, partsOf(at)("colours", title, "working", { session: "colours" })],
      needsYou: 3,
    },
  };
}

/** An ask of the coordinator for a folder for one thread. */
export function folderAsk(
  id: string,
  folder: Partial<NonNullable<MissionAsk["folder"]>> = {},
  fields: Partial<MissionAsk> = {},
): MissionAsk {
  const places = folder.places ?? [{ path: "/home/sam/work/tea-notes", git: true }];
  const title = folder.title ?? "List the tea notes";
  return {
    id: idOf(id),
    kind: "folder",
    text: `May the thread “${title}” work in this folder? ${places[0]!.path}`,
    choices: ["Allow once", "No"],
    blocks: true,
    part: null,
    session: null,
    item: null,
    at: Date.now() - minute,
    folder: { title, starts: true, places, worktree: true, ...folder },
    ...fields,
  };
}

const largeCounts = {
  working: 16,
  checking: 4,
  next: 10,
  done: 170,
  decisions: 500,
  /** The messages and steps in the chat of the coordinator. */
  chat: 1000,
  /** The sessions that do not belong to the project. */
  otherSessions: 1000,
};

/** Five items of the chat make a turn, which each fourth time the person begins. */
function chatItem(index: number, time: number): ItemDraft {
  const turn = Math.floor(index / 5) + 1;
  const place = { id: `chat${index}`, time };
  switch (index % 5) {
    case 0:
      return turn % 4 === 0
        ? { ...place, kind: "user", text: `What is left of bed ${turn}?` }
        : {
            ...place,
            kind: "user",
            automatic: "mission",
            news: { reported: 1, merged: turn % 2, decided: 0 },
            text: `Bed ${turn} ended its turn.`,
          };
    case 1:
      return { ...place, kind: "thinking", text: `Bed ${turn} comes first.`, streaming: false };
    case 2:
    case 3:
      return {
        ...place,
        kind: "tool",
        tool: {
          kind: "command",
          command: `pnpm test bed-${turn}`,
          output: "All passed",
          outputTruncated: false,
          exitCode: 0,
        },
        status: "done",
        duration: 400,
      };
    default:
      return {
        ...place,
        kind: "agent",
        author: "Sample agent",
        model: null,
        text: `Bed ${turn} is ready.\n\n${"It has water and light. ".repeat(turn % 7)}`,
        streaming: false,
      };
  }
}

/** A project with many parts, whose sessions work from the beginning, beside many other sessions. */
export function largeProject(counts: Partial<typeof largeCounts> = {}, now = Date.now()) {
  const size = { ...largeCounts, ...counts };
  const ago = (minutes: number) => now - minutes * minute;
  const { sample, mission } = friends(now);
  const sessions: Session[] = [
    session("chat", {
      title: "A garden for the whole street",
      state: "done",
      ...inMission(),
      created: now - 60 * day,
    }),
  ];
  const parts: MissionPart[] = [];
  for (const state of ["done", "checking", "working", "next"] as const)
    for (let count = 1; count <= size[state]; count++) {
      const id = `${state}${count}`;
      const title = `Bed ${count}, ${state}`;
      const at = ago((size[state] - count) * 60 + 1);
      parts.push(partsOf(at)(id, title, state, { session: state === "next" ? null : id }));
      if (state === "next") continue;
      const works = { state: "working", workingSince: ago(count) } as const;
      sessions.push(
        session(id, {
          title,
          ...(state === "working" ? works : { state: "done" }),
          ...inMission(id),
          lastActivity: at,
        }),
      );
    }
  for (let count = 1; count <= size.otherSessions; count++)
    sessions.push(
      session(`other${count}`, {
        title: `Another garden, plan ${count}`,
        project: count % 2 === 0 ? "p1" : "p2",
        state: "done",
        lastActivity: ago(count * 90),
      }),
    );
  const recent = 100;
  const chat = Array.from({ length: size.chat }, (_, index) => {
    const age = size.chat - index;
    return chatItem(index, age <= recent ? ago(age / 4) : ago(age / 4) - day);
  });
  return {
    sample: { ...sample, sessions, timelines: { chat } },
    mission: {
      ...mission,
      mission: { ...mission.mission, title: "A garden for the whole street", maxSessions: 16 },
      parts,
      decisions: Array.from({ length: size.decisions }, (_, index) =>
        decisionsOf(ago(index * 60 + 30))(`decision${index}`, `Bed ${index + 1} gets a path`, {
          differs: index % 40 === 0,
        }),
      ),
      asks: [
        {
          id: idOf("month"),
          kind: "question" as const,
          text: "Which month should the calendar open with?",
          choices: ["The one of today", "March"],
          blocks: true,
          part: null,
          session: null,
          item: null,
          at: ago(20),
        },
        {
          id: idOf("look"),
          kind: "look" as const,
          text: "Look at the new map of the beds",
          choices: [],
          blocks: false,
          part: idOf("done1"),
          session: "done1",
          item: null,
          at: ago(19),
        },
      ],
    },
  };
}

export function friendsSource(options: MockOptions = {}, now?: number) {
  const { sample, mission } = friends(now);
  return createMockSource(sample, { missions: [mission], ...options });
}

interface ProjectDraft extends Partial<
  Pick<MockMission["mission"], "title" | "icon" | "color" | "createdAt" | "updatedAt">
> {
  /** Its id begins with it, and it names the session of its coordinator. */
  name: string;
  archived?: number;
  needsYou?: number;
  /** Fields of the coordinator's session. */
  chat?: Partial<Session>;
  /** How many threads work. */
  working?: number;
}

/** Many projects with little in them, for the lists. Their ids are padded names. */
export function projectsSource(drafts: readonly ProjectDraft[], options: MockOptions = {}) {
  const { mission } = friends();
  const sessions: Session[] = [];
  const missions = drafts.map(
    ({ name, archived, needsYou = 0, chat, working = 0, ...fields }): MockMission => {
      const id = idOf(name);
      const updatedAt = fields.updatedAt ?? Date.now() - day;
      const own = { archivedAt: archived ?? null, lastActivity: updatedAt };
      sessions.push(
        { ...session(name, { ...own, mission: { id }, state: "done" }), ...chat } as Session,
        ...Array.from({ length: working }, (_, index) =>
          session(`${name}-${index}`, {
            ...own,
            state: "working",
            workingSince: updatedAt,
            startedBy: name,
            mission: { id, part: idOf(`part${index}`) },
          }),
        ),
      );
      return {
        mission: {
          ...mission.mission,
          id,
          title: name,
          icon: "",
          createdAt: updatedAt - day,
          session: name,
          ...fields,
          updatedAt,
          archivedAt: archived ?? null,
        },
        needsYou,
      };
    },
  );
  return createMockSource(
    { projects: [project("p1", "whale")], sessions },
    { missions, ...options },
  );
}
