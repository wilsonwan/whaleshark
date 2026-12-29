import { describe, expect, test } from "vite-plus/test";
import { missionLimits } from "@whaleshark/protocol";
import { project } from "../tools/test-session-tools.ts";
import { MissionStore } from "./store.ts";
import { addParts, begin, type Harness, launchPart, settle, setup } from "./test-missions.ts";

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

describe("a folder that was removed from Whaleshark", () => {
  const another = { id: "other", name: "Another", path: "/srv/other" };
  const missionOf = async (h: Harness, id: string) => (await h.ask("missions.get", { id })).mission;

  test("is named by its project until an update of the folders leaves it out", async () => {
    const h = setup();
    const { id, chief } = await begin(h, { folders: [project, "other"] });
    const before = await missionOf(h, id);
    expect(before).not.toHaveProperty("goneFolders");
    await h.ask("projects.remove", { id: "other" });
    const mission = await missionOf(h, id);
    expect(mission).toMatchObject({ folders: [project], goneFolders: [another] });
    expect(mission.updatedAt).toBeGreaterThan(before.updatedAt);

    const [part] = await addParts(h, chief, "Basket");
    expect(
      await h.call("mission_start_session", { part, text: "Build it", folder: "other" }, chief),
    ).toHaveProperty("error");

    await h.ask("missions.update", { id, title: "Shop" });
    expect(await missionOf(h, id)).toMatchObject({ goneFolders: [another] });
    const { mission: saved } = await h.ask("missions.update", {
      id,
      folders: mission.folders,
      ifUnchanged: { folders: mission.folders },
    });
    expect(saved.folders).toEqual([project]);
    expect(saved).not.toHaveProperty("goneFolders");
    expect(new MissionStore(h.db).get(id).folders).toEqual([project]);
  });

  test("leaves a full list too, which keeps the folder that stands outside of it", async () => {
    const h = setup({ projects: missionLimits.folders });
    const { id } = await begin(h);
    const store = new MissionStore(h.db);
    const folders = Array.from({ length: missionLimits.folders }, (_, index) => String(index));
    store.save({ ...store.get(id), folders: ["other", ...folders] });
    await h.ask("projects.remove", { id: "other" });
    const mission = await missionOf(h, id);
    expect(mission.folders).toHaveLength(missionLimits.folders);
    expect(mission.goneFolders).toEqual([another]);
    const { mission: saved } = await h.ask("missions.update", { id, folders: mission.folders });
    expect(saved).not.toHaveProperty("goneFolders");
    expect(store.get(id).folders).toEqual(folders);
  });

  test("gives its place to another one when the coordinator worked in it", async () => {
    const h = setup({ projects: 1 });
    const { id, chief } = await begin(h);
    await h.end(chief);
    await h.ask("projects.remove", { id: project });
    expect(await missionOf(h, id)).toMatchObject({
      folders: [],
      goneFolders: [{ id: project, name: "API", path: "/srv/api" }],
    });
    const { mission } = await h.ask("missions.update", { id, folders: ["0"] });
    expect(mission.folders).toEqual(["0"]);
    expect(mission).not.toHaveProperty("goneFolders");
  });
});
