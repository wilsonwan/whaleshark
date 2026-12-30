import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { project } from "../tools/test-session-tools.ts";
import { MissionStore } from "./store.ts";
import { addParts, agent, begin, launchPart, setup } from "./test-missions.ts";

test.each([project, "other"])("a visible list can replace removed folder %s", async (gone) => {
  const h = setup({ projects: 1 });
  const folders = [project, "other"];
  const { id, chief } = await begin(h, { folders });
  await h.end(chief);
  await h.ask("projects.remove", { id: gone });
  const kept = folders.filter((folder) => folder !== gone);
  const { mission } = await h.ask("missions.update", { id, rules: "Write tests first." });
  expect(mission.folders).toEqual(kept);
  expect(mission.goneFolders).toMatchObject([
    { id: gone, name: gone === project ? "API" : "Another" },
  ]);
  const store = new MissionStore(h.db);
  expect(store.get(id).folders).toEqual(folders);
  const next = [...kept, "0"];
  const saved = await h.ask("missions.update", {
    id,
    folders: next,
    ifUnchanged: { folders: kept },
  });
  expect(saved.mission.folders).toEqual(next);
  expect(store.get(id).folders).toEqual(next);
  expect((await h.ask("missions.get", { id })).mission).not.toHaveProperty("goneFolders");
});

test("another folder can take the place of the only one when it is gone", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { folders: [project] });
  await h.end(chief);
  await h.ask("projects.remove", { id: project });
  const { mission } = await h.ask("missions.get", { id });
  expect(mission.folders).toEqual([]);
  expect(mission.goneFolders).toMatchObject([{ id: project, name: "API" }]);
  const saved = await h.ask("missions.update", { id, folders: ["other"] });
  expect(saved.mission.folders).toEqual(["other"]);
  expect(saved.mission).not.toHaveProperty("goneFolders");
});

test("a removed folder cannot start a thread in a different folder", async () => {
  const h = setup();
  const { id, chief } = await begin(h, { folders: [project, "other"] });
  await h.ask("projects.remove", { id: "other" });
  const [part] = await addParts(h, chief, "Shipping");
  const opened = h.agent.opened.length;
  const input = { part, text: "Start", folder: "other" };
  const refused = await h.call("mission_start_session", input, chief);
  expect(refused).toMatchObject({ error: expect.stringContaining("no folder with that name") });
  expect(h.agent.opened).toHaveLength(opened);
  const worker = await launchPart(h, chief, part!);
  expect(h.data(worker).project).toBe(project);
  const { mission } = await h.ask("missions.update", {
    id,
    folders: [project],
    ifUnchanged: { folders: [project] },
  });
  expect(mission).not.toHaveProperty("goneFolders");
});

test("a private folder stays first when a removed folder is left out", async () => {
  const home = mkdtempSync(join(tmpdir(), "kept-folders-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const h = setup({ features: ["mission-names"], home, dataDir: join(home, "data") });
  const { mission } = await h.ask("missions.create", {
    title: "Orders",
    icon: "",
    coordinator: agent,
    worker: agent,
  });
  const { id, folders } = mission;
  expect(mission.standIn).toContain("folder");
  await h.ask("missions.update", { id, folders: [...folders, "other"] });
  await h.ask("projects.remove", { id: "other" });
  const read = await h.ask("missions.get", { id });
  expect(read.mission.goneFolders?.map((folder) => folder.id)).toEqual(["other"]);
  expect(read.mission.folders).toEqual(folders);
  const saved = await h.ask("missions.update", { id, folders, ifUnchanged: { folders } });
  expect(saved.mission.folders).toEqual(folders);
  expect(saved.mission).not.toHaveProperty("goneFolders");
});

test("files removed by a person or the coordinator survive undo", async () => {
  const h = setup();
  const { id, chief } = await begin(h);
  const name = "orders.md";
  const text = "Keep the receipt.\n";
  const kept = () =>
    h.db.prepare("SELECT * FROM mission_files_removed WHERE mission = ? ORDER BY removed").all(id);
  await h.result("mission_remember", { file: name, text }, chief);
  const { updatedAt } = await h.ask("missions.readFile", { id, name });
  h.clock.advance(1);
  const remove = { id, name, text: null, ifUpdatedAt: updatedAt };
  const removed = h.clock.now();
  await h.ask("missions.writeFile", remove);
  const first = { mission: id, name, text, updated: updatedAt, removed };
  expect(kept()).toEqual([first]);
  expect((await h.ask("missions.get", { id })).files).toEqual([]);
  await h.ask("missions.writeFile", { id, name, text, ifUpdatedAt: null });
  expect((await h.ask("missions.readFile", { id, name })).text).toBe(text);
  h.clock.advance(1);
  const changed = "Keep each receipt for a year.";
  await h.result("mission_remember", { file: name, text: changed }, chief);
  const updated = h.clock.now();
  expect((await h.request("missions.writeFile", remove)).error?.code).toBe("conflict");
  expect(kept()).toEqual([first]);
  h.clock.advance(1);
  await h.result("mission_remember", { file: name, text: null }, chief);
  expect(kept()).toEqual([
    first,
    { mission: id, name, text: changed, updated, removed: h.clock.now() },
  ]);
  expect((await h.ask("missions.get", { id })).files).toEqual([]);
});
