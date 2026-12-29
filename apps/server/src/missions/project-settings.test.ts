import { describe, expect, test } from "vite-plus/test";
import { project } from "../tools/test-session-tools.ts";
import { begin, launchPart, addParts, settle, setup, type Harness } from "./test-missions.ts";

const choose = (h: Harness, session: string, model: string | null, level?: string) =>
  h.sessions.setModel({ session, model, thinkingLevel: level ?? null });

const notices = (h: Harness, session: string) =>
  h.sessions
    .fetch({ session })
    .items.flatMap((item) => (item.kind === "notice" ? [item.text] : []));

describe("the line about another model", () => {
  test("stands in the conversation of a thread and of the coordinator, and not in the agent's", async () => {
    const h = setup();
    const { chief } = await begin(h);
    const [part] = await addParts(h, chief, "Basket");
    const thread = await launchPart(h, chief, part!);
    const turns = h.agentOf(thread).turns.length;

    await choose(h, thread, "large", "high");
    await choose(h, thread, "large", "low");
    await choose(h, thread, "large");
    await choose(h, thread, null);
    expect(notices(h, thread)).toEqual([
      "The model was changed to Large, high.",
      "The model was changed to Large, low.",
      "The model was changed to Large.",
      "The model was changed to the default model.",
    ]);
    expect(h.agentOf(thread).turns).toHaveLength(turns);

    await choose(h, chief, "small");
    expect(notices(h, chief).at(-1)).toBe("The model was changed to Small.");
    expect(notices(h, thread)).toHaveLength(4);
  });

  test("is not written when nothing changed, or for a session outside a project", async () => {
    const h = setup();
    const { chief } = await begin(h);
    const before = notices(h, chief);
    await choose(h, chief, "large", "high");
    expect(notices(h, chief)).toEqual(before);

    const { session } = h.sessions.start({ project, agent: "test", mode: "ask" });
    h.sessions.send({ session: session.id, text: "Hello" });
    await settle();
    await choose(h, session.id, "large");
    expect(h.data(session.id).model).toBe("large");
    expect(notices(h, session.id)).toEqual([]);
  });

  test("waits for the first message", async () => {
    const h = setup({ features: ["mission-names"] });
    await begin(h);
    const { chief } = await begin(h);
    expect(h.chat(chief)).toEqual([]);
    await choose(h, chief, "small");
    expect(notices(h, chief)).toEqual([]);
    await h.ask("sessions.send", { session: chief, text: "Begin" });
    await choose(h, chief, "large");
    expect(notices(h, chief)).toEqual(["The model was changed to Large."]);
  });
});
