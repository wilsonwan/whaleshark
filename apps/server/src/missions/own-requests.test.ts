import { expect, test } from "vite-plus/test";
import type { ApprovalSubject } from "@whaleshark/protocol";
import { addParts, approval, begin, settle, setup, type Harness } from "./test-missions.ts";

const choices = approval.choices;
let requests = 0;

/** What the person sees when the agent of a session asks to use a tool. */
async function asked(
  h: Harness,
  session: string,
  name: string,
  input: object,
  more: { title?: string; more?: string } = {},
) {
  const { title = "Use a tool", ...context } = more;
  const subject = { kind: "tool", name, input: JSON.stringify(input) };
  const details = { kind: "approval", title, reason: null, subject, choices };
  const key = String(++requests);
  h.report(session, { type: "request", key, details, ...context });
  await settle();
  const item = h.sessions.fetch({ session }).items.at(-1);
  if (item?.kind !== "request" || item.details.kind !== "approval") throw new Error("No request");
  const line = h.data(session).line?.text;
  const shown = item.details.subject as Extract<ApprovalSubject, { kind: "tool" }>;
  h.report(session, { type: "request-withdrawn", key });
  await settle();
  return {
    asks: item.details.asks,
    line,
    name: shown.name,
    input: JSON.parse(shown.input!) as object,
  };
}

async function project() {
  const h = setup();
  const { chief } = await begin(h);
  const [menu] = await addParts(h, chief, "Write the menu");
  return { h, chief, menu: menu! };
}

test("the coordinator asks with the names of its threads", async () => {
  const { h, chief, menu } = await project();
  const start = "mcp__whaleshark__mission_start_session";
  const asks = "Start the thread “Write the menu”?";
  expect(await asked(h, chief, start, { part: menu, text: "Go" })).toEqual({
    asks,
    line: asks,
    name: start,
    input: { part: "Write the menu", text: "Go" },
  });
  const follow = "whaleshark.mission_follow_up";
  const title = "Use mission_follow_up from whaleshark?";
  const words = "Write to the thread “Write the menu”?";
  expect(await asked(h, chief, follow, { thread: menu, text: "Go" }, { title })).toEqual({
    asks: words,
    line: words,
    name: follow,
    input: { thread: "Write the menu", text: "Go" },
  });
  expect(await asked(h, chief, start, { title: "Cups", text: "Go" })).toMatchObject({
    asks: "Start a new thread, “Cups”?",
    input: { title: "Cups", text: "Go" },
  });
  expect(h.agentOf(chief).answers).toEqual([]);
});

test("a thread of another project stays an id", async () => {
  const { h, chief } = await project();
  const other = await begin(h, { title: "Another" });
  const [secret] = await addParts(h, other.chief, "Not for here");
  expect(
    await asked(h, chief, "whaleshark__mission_follow_up", { thread: secret, text: "Go" }),
  ).toMatchObject({ asks: "Go on in a thread?", input: { thread: secret } });
  expect(
    await asked(h, await h.running(), "whaleshark_mission_start_session", { part: secret }),
  ).toMatchObject({ asks: "Start a thread?", input: { part: secret } });
});

test("no tool of ours is asked for by its name, in any session", async () => {
  const { h } = await project();
  const session = await h.running();
  const names = [...h.optionsForTools.catalogue.entries.values()];
  expect(names.length).toBeGreaterThan(50);
  for (const { name, title } of names) {
    const { asks } = await asked(h, session, "mcp__whaleshark__" + name, {});
    expect(asks).toBe(`${title}?`);
  }
});

test("a yes that allows more than what is shown keeps its question and its input", async () => {
  const { h, chief, menu } = await project();
  const input = { thread: menu };
  const more = "Uses the network";
  expect(await asked(h, chief, "whaleshark.mission_follow_up", input, { more })).toMatchObject({
    asks: "Allow this?",
    input,
  });
});
