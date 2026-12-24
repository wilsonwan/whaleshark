import { describe, expect, test } from "vite-plus/test";
import { app, computer, has, startNamed, stop, useNamedServers } from "./named-servers";

useNamedServers();

const hour = 60 * 60 * 1000;

describe("two servers and two apps", () => {
  test("a change made anywhere is everywhere, through an app that is connected to both", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const desk = app();
    const laptop = app();
    desk.connect("one");
    desk.connect("two");
    laptop.connect("two");
    await Promise.all([desk.inStep("one"), desk.inStep("two"), laptop.inStep("two")]);
    laptop.kept.change("theme", "dark");
    await has(desk, "theme", "dark");
    const third = app();
    third.connect("one");
    await has(third, "theme", "dark");
    desk.kept.change("sidebar.sort", "name");
    await Promise.all([has(laptop, "sidebar.sort", "name"), has(third, "sidebar.sort", "name")]);
  }, 60_000);

  test("a new, empty server has the settings within a second of the first connection", async () => {
    await startNamed("one");
    const desk = app();
    desk.kept.change("theme", "dark");
    desk.kept.write("font", "inter");
    desk.kept.write("sidebar.sort", "active");
    const at = new Map<string, number>();
    desk.sync.subscribe(() => {
      const { state } = desk.sync.inStep("one");
      if (!at.has(state)) at.set(state, Date.now());
    });
    desk.connect("one");
    await desk.inStep("one");
    expect(at.get("in-step")! - at.get("exchanging")!).toBeLessThan(1000);
    const phone = app();
    phone.connect("one");
    await has(phone, "theme", "dark");
    expect(phone.value("font")).toBe("inter");
    expect(phone.value("sidebar.sort")).toBeUndefined();
  }, 60_000);

  test("clocks that are hours off in both directions do not hide a later change", async () => {
    await startNamed("one");
    const [ahead, behind] = [app(11 * hour), app(-11 * hour)];
    ahead.connect("one");
    behind.connect("one");
    await Promise.all([ahead.inStep("one"), behind.inStep("one")]);
    ahead.kept.change("theme", "dark");
    await has(behind, "theme", "dark");
    behind.kept.change("theme", "light");
    await has(ahead, "theme", "light");
  }, 60_000);
});

describe("settings that a server itself uses", () => {
  test("a change made on one computer is on every other, also on one that was off", async () => {
    const two = await startNamed("two");
    await startNamed("one");
    const desk = app();
    desk.connect("one");
    desk.connect("two");
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await Promise.all([desk.inStep("one"), desk.inStep("two")]);
    await forge.change({ branchPrefix: "feat/", scope: "everywhere" });
    await kiln.has({ branchPrefix: "feat/", onlyHere: [] });
    const id = await forge.addWord("Whaleshark");
    await kiln.hasWords(["Whaleshark"]);
    await kiln.addWord("Forge");
    await stop(two);
    await forge.removeWord(id);
    await forge.change({ worktreeIdleDays: 30, defaultPermissionMode: "ask" });
    await desk.inStep("one");
    await startNamed("two");
    const again = await computer("two");
    await again.has({ worktreeIdleDays: 30, defaultPermissionMode: "full-access" });
    for (const one of [forge, again]) await one.hasWords(["Forge"]);
  }, 60_000);

  test("computers that never met agree on the one met first, or on the last change", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await kiln.change({ branchPrefix: "kiln/", onlyModels: { b: ["y"] }, agentPreferences: {} });
    await forge.change({ branchPrefix: "forge/", onlyModels: { a: ["x"] }, agentPreferences: {} });
    await kiln.change({ snoozeUntilLimit: true });
    const desk = app();
    desk.connect("one");
    await desk.inStep("one");
    desk.connect("two");
    for (const one of [forge, kiln])
      await one.has({
        branchPrefix: "forge/",
        snoozeUntilLimit: true,
        onlyModels: one === forge ? { a: ["x"], b: ["y"] } : { b: ["y"], a: ["x"] },
      });
    expect(desk.sync.meetings.met()).toEqual([
      {
        computer: "two",
        had: [{ setting: "branchPrefix", parts: new Map([["", "kiln/"]]) }],
      },
    ]);
  }, 60_000);

  test("a value for one computer only stays there, until it goes back to the shared one", async () => {
    await Promise.all([startNamed("one"), startNamed("two")]);
    const desk = app();
    desk.connect("one");
    desk.connect("two");
    const [forge, kiln] = [await computer("one"), await computer("two")];
    await Promise.all([desk.inStep("one"), desk.inStep("two")]);
    await kiln.change({ branchPrefix: "kiln/", scope: "here" });
    await forge.change({ branchPrefix: "feat/", scope: "everywhere" });
    await forge.change({ worktreeIdleDays: 7, scope: "everywhere" });
    await kiln.has({ worktreeIdleDays: 7, branchPrefix: "kiln/", onlyHere: ["branchPrefix"] });
    expect(forge.settings().branchPrefix).toBe("feat/");
    await kiln.follow(["branchPrefix"]);
    await kiln.has({ branchPrefix: "feat/", onlyHere: [] });
  }, 60_000);
});

test("an older app between two newer ones loses nothing of a later version", async () => {
  await Promise.all([startNamed("one"), startNamed("two")]);
  const later = app();
  later.kept.change("later.version", { depth: [1, null] });
  const leave = later.connect("one");
  await later.inStep("one");
  leave();
  const today = app();
  today.connect("one");
  today.connect("two");
  await Promise.all([has(today, "later.version", { depth: [1, null] }), today.inStep("two")]);
  await today.inStep("one");
  const other = app();
  other.connect("two");
  await has(other, "later.version", { depth: [1, null] });
}, 60_000);
