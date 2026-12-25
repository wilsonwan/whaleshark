import type { MissionDecision, MissionPart } from "@whaleshark/protocol";
import { createMockSource, type MockOptions } from "./app";
import type { Session } from "../sessions";
import { approvalRequest } from "./requests";
import { type ItemDraft, needing, openItem, project, session } from "./sessions";

type MockMission = NonNullable<MockOptions["missions"]>[number];

const minute = 60_000;
const day = 24 * 60 * minute;
const idOf = (name: string) => name.padEnd(22, "_");

export const missionId = idOf("friends");
const inMission = (part?: string) => ({
  mission: { id: missionId, ...(part !== undefined && { part: idOf(part) }) },
});

/** A project at noon of a day, with one permission and one result that wait for the person. */
export function friends(now = Date.now()) {
  const ago = (minutes: number) => now - minutes * minute;
  const part = (
    id: string,
    title: string,
    state: string,
    fields: Partial<MissionPart> = {},
  ): MissionPart => ({
    id: idOf(id),
    title,
    detail: "",
    state,
    note: "",
    session: null,
    pullRequests: [],
    updatedAt: ago(60),
    ...fields,
  });
  const decision = (id: string, what: string, fields: Partial<MissionDecision> = {}) => ({
    id: idOf(id),
    what,
    instead: "",
    undo: "",
    differs: false,
    part: null,
    at: ago(90),
    ...fields,
  });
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
  const chat: ItemDraft[] = [
    { id: "y1", kind: "user", text: "Start with the hub.", time: now - day },
    {
      id: "y2",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: "The hub comes first, then the installers.",
      streaming: false,
      time: now - day + minute,
    },
    { id: "t1", kind: "user", text: "How far is the hub?", time: ago(50) },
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
      news: { reported: 3, merged: 2, decided: 1 },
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

export function friendsSource(options: MockOptions = {}, now?: number) {
  const { sample, mission } = friends(now);
  return createMockSource(sample, { missions: [mission], ...options });
}
