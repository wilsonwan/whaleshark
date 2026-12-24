import type { SavedSetting } from "@whaleshark/protocol";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { SourceProvider, type MachineSettings, type SessionSource } from "../sessions";
import { connectedState, fakeServer, flush, result } from "../test/server";
import { followSettings, MetNotice } from ".";

const now = Date.now();
const forgeId = "00000000-0000-4000-8000-00000000000f";
const kilnId = "00000000-0000-4000-8000-00000000000a";
const base: MachineSettings = { defaultPermissionMode: "ask", defaultProjectTrust: "ask" };
const word = "server.words/0123456789abcdef0123456789abcdef";

const by = (server: string) => `server-${server}-00000000`;
const made = (server: string, name: string, value: unknown, at = 0): SavedSetting => ({
  name: name.includes("/") ? name : `server.${name}`,
  value,
  stamp: { at, count: 0, by: by(server) },
});
const kept = (name: string) =>
  JSON.parse(localStorage.getItem(`whaleshark.setting.${name}`) ?? "null") as {
    value: unknown;
    stamp: { at: number; count: number };
  } | null;

async function meet(computer: string, settings: SavedSetting[]) {
  const fake = fakeServer(connectedState(1, "0.0.0", ["saved-settings"]));
  followSettings(computer, fake.server);
  await act(flush);
  await act(async () => fake.replyTo("savedSettings.subscribe", result({ settings })));
  const put = fake.requests.find(({ method }) => method === "savedSettings.put");
  if (put) {
    await act(async () => fake.replyTo("savedSettings.put", result({ refused: [] })));
    return (put.params as { settings: SavedSetting[] }).settings;
  }
  return [];
}

const updateSettings = vi.fn(async (_change: unknown) => ({ ok: true, value: undefined }));
beforeEach(() => updateSettings.mockClear());

/** The notice in an app with the computer forge, whose settings now are `settings`. */
function show({ settings = base, connected = true } = {}) {
  const connection = connected
    ? { source: "sample" }
    : { source: "server", state: { state: "connecting", machine: "forge" } };
  const state = { machines: [{ id: "forge", name: "Forge", connection, settings }] };
  const source = {
    getState: () => state,
    getConnection: () => connection,
    subscribe: () => () => {},
    subscribeConnection: () => () => {},
    forMachine: () => ({ updateSettings }),
  } as unknown as SessionSource;
  render(
    <SourceProvider source={source}>
      <MetNotice />
    </SourceProvider>,
  );
}
const notice = () => screen.queryByRole("region", { name: "Settings on Forge" });
const press = async (name: string) => userEvent.setup().click(screen.getByRole("button", { name }));

test("the computer met first gives its values, and one met later takes them and is told of", async () => {
  show();
  await meet("kiln", [made(kilnId, "branchPrefix", "kiln/"), made(kilnId, "worktreeSweep", true)]);
  expect(notice()).toBeNull();
  const sent = await meet("forge", [
    made(forgeId, "branchPrefix", "forge/"),
    made(forgeId, "worktreeSweep", true),
    made(forgeId, "snoozeUntilLimit", true),
  ]);
  expect(new Map(sent.map(({ name, value }) => [name, value]))).toEqual(
    new Map<string, unknown>([
      ["server.branchPrefix", "kiln/"],
      ["server.worktreeSweep", true],
      ["server.snoozeUntilLimit", true],
    ]),
  );
  expect(notice()?.textContent).toContain("They differed in: fixed word of branch names.");
  await press("Undo");
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({ branchPrefix: "forge/", scope: "here" });
  expect(notice()).toBeNull();
  expect(kept("server.branchPrefix")?.value).toBe("kiln/");
});

test("the one changed last wins where that is known, and Undo gives the others theirs again", async () => {
  show();
  await meet("kiln", [
    made(kilnId, "branchPrefix", "kiln/", now - 2000),
    made(kilnId, "worktreeIdleDays", 7, now - 2000),
  ]);
  await meet("forge", [
    made(forgeId, "branchPrefix", "forge/", now - 1000),
    made(forgeId, "worktreeIdleDays", 30, now - 3000),
  ]);
  expect(kept("server.branchPrefix")?.value).toBe("forge/");
  expect(kept("server.worktreeIdleDays")?.value).toBe(7);
  await press("Undo");
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    branchPrefix: "forge/",
    worktreeIdleDays: 30,
    scope: "here",
  });
  expect(kept("server.branchPrefix")?.value).toBe("kiln/");
  expect(kept("server.branchPrefix")!.stamp.at).toBeGreaterThanOrEqual(now);
  expect(kept("server.worktreeIdleDays")?.stamp.at).toBe(now - 2000);
});

test("lists join without a notice, a word with the spellings of both", async () => {
  show();
  const term = (id: string, heardAs: string[]) => ({ id, term: "Whaleshark", heardAs, updated: 1 });
  await meet("kiln", [
    made(kilnId, word, term("a", ["whale shark"])),
    made(kilnId, "server.favorites/fake/a", { name: "A", provider: null, starred: 1 }),
  ]);
  const sent = await meet("forge", [
    made(forgeId, word, term("b", ["Whale Shark", "wale"])),
    made(forgeId, "server.favorites/fake/b", { name: "B", provider: null, starred: 1 }),
  ]);
  expect(notice()).toBeNull();
  expect(kept(word)?.value).toEqual(term("a", ["whale shark", "wale"]));
  expect(sent.map(({ name }) => name).sort()).toEqual([
    "server.favorites/fake/a",
    "server.favorites/fake/b",
    word,
  ]);
});

test("Undo gives back a whole list, and what stays with the computer is not touched", async () => {
  const env = [{ name: "REGION", value: "here" }];
  show({ settings: { ...base, agentPreferences: { fake: { hidden: ["a"], env } } } });
  await meet("kiln", [made(kilnId, "server.agentPreferences/fake", { hidden: ["a"] })]);
  await meet("forge", [
    made(forgeId, "server.agentPreferences/fake", { hidden: ["b"] }),
    made(forgeId, "server.agentPreferences/fake/new", { name: "New" }),
  ]);
  expect(notice()?.textContent).toContain("models shown");
  await press("Undo");
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    agentPreferences: { fake: { hidden: ["b"], env, added: [{ id: "new", name: "New" }] } },
    scope: "here",
  });
});

test("a difference on a computer that already met the others is only a change, and says nothing", async () => {
  show();
  await meet("kiln", [made(kilnId, "branchPrefix", "kiln/", now - 2000)]);
  await meet("forge", [
    made(forgeId, "branchPrefix", "forge/", now - 1000),
    made(kilnId, "worktreeIdleDays", 7, now - 3000),
  ]);
  expect(kept("server.branchPrefix")?.value).toBe("forge/");
  expect(notice()).toBeNull();
});

test("a removed word does not come back from a computer that still has it", async () => {
  await meet("kiln", [made(kilnId, word, null, now - 1000)]);
  await meet("forge", [made(forgeId, word, { term: "Whaleshark", heardAs: ["wale"] })]);
  expect(kept(word)?.value).toBeNull();
});

test("Got it ends the notice for good, and Undo waits for the computer", async () => {
  show({ connected: false });
  await meet("kiln", [made(kilnId, "branchPrefix", "kiln/")]);
  await meet("forge", [made(forgeId, "branchPrefix", "forge/")]);
  expect(screen.getByRole("button", { name: "Undo" })).toHaveProperty("disabled", true);
  expect(notice()?.textContent).toContain("Connect to Forge to undo.");
  await press("Got it");
  expect(notice()).toBeNull();
  await meet("forge", [made(kilnId, "branchPrefix", "kiln/")]);
  expect(notice()).toBeNull();
});
