import type { Mission } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { sessionDraft } from "../composer";
import { renderApp, showView } from "../test/app";
import { friends, missionId } from "../test/missions";
import { createMockSource, type ItemDraft, project, session } from "../test/sessions";

const turn = { model: null, effort: null };
const said = (count: number, before = 0): ItemDraft[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `m${index}`,
    kind: "user",
    text: `Message ${index}`,
    turn,
    time: Date.now() - before - (count - index) * 1000,
  }));

function projectWith(fields: Partial<Mission>, chat: ItemDraft[] = []) {
  const { mission } = friends();
  return createMockSource(
    {
      projects: [
        project("p1", "whale"),
        project("p2", "website"),
        { ...project("private", "Without a folder"), withoutFolder: true },
      ],
      sessions: [
        session("chat", { state: "done", mission: { id: missionId } }),
        session("mine", { state: "done" }),
      ],
      timelines: { chat },
    },
    {
      missions: [
        {
          ...mission,
          mission: { ...mission.mission, title: "Tea timer", goal: "Boil water", ...fields },
          parts: [],
          decisions: [],
          asks: [],
          needsYou: 0,
        },
      ],
    },
  );
}

const nameOnly = {
  opening: "waits",
  standIn: ["goal", "folder"],
  goal: "Tea timer",
  folders: ["private"],
  endless: true,
};

const go = () => act(() => showView({ kind: "mission", machine: "local", id: missionId }));

async function open(source: ReturnType<typeof createMockSource>) {
  const app = renderApp({ source });
  go();
  await screen.findByRole("region", { name: "Conversation" });
  return { ...app, source };
}

const conversation = () => within(screen.getByRole("region", { name: "Conversation" }));
const greeting = () => conversation().queryByRole("region", { name: "Start of the project" });
const words = async () =>
  (await conversation().findByRole("region", { name: "Start of the project" })).querySelector("p")!
    .textContent;
const start = (name: string) => conversation().getByRole("button", { name });
const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

describe("what it says", () => {
  test.each([
    [nameOnly, /^Tea timer is ready\. Write what you want to do, one thing or a whole list\./],
    [
      { opening: "waits", standIn: ["folder"] },
      /^Tea timer is ready\. Its goal is saved, and the coordinator reads it with your first message\. Write/,
    ],
    [{ opening: "waits" }, /Its goal is saved/],
    [
      { opening: "begins", standIn: ["folder"] },
      /^The coordinator of Tea timer first looks at what you gave it, and suggests where to begin\. Nothing starts before you say so\. You can write at any time\.$/,
    ],
    [{ opening: "begins", standIn: ["goal"] }, /first looks at what you gave it, and/],
    [{ opening: "begins" }, /first looks at what you gave it, and/],
    [{ opening: "begins", standIn: ["goal", "folder"] }, /first looks at what you gave it, and/],
    [{ opening: "a word of tomorrow" }, /^Tea timer is ready\./],
  ])("the opening %j", async (fields, wanted) => {
    await open(projectWith(fields));
    expect(await words()).toMatch(wanted);
    expect(screen.queryByText("No messages yet")).toBeNull();
    const ways = conversation().getByRole("group", { name: "Ways to begin" });
    expect(within(ways).getAllByRole("button")).toHaveLength(3);
  });

  test("a project without an opening is as it was", async () => {
    await open(projectWith({}));
    expect(await screen.findByText("No messages yet")).toBeTruthy();
    expect(greeting()).toBeNull();
  });

  test("an empty chat shows nothing until the opening is known", async () => {
    const source = projectWith(nameOnly);
    const call = source.missions!.call;
    let answer = () => {};
    vi.spyOn(source.missions!, "mission").mockReturnValue(undefined);
    vi.spyOn(source.missions!, "call").mockImplementation(async (method, params) => {
      await new Promise<void>((resolve) => (answer = resolve));
      return call(method, params);
    });
    await open(source);
    expect(screen.queryByText("No messages yet")).toBeNull();
    expect(greeting()).toBeNull();
    answer();
  });

  test("it has the present name", async () => {
    const { source } = await open(projectWith(nameOnly));
    await words();
    await act(async () => {
      await source.missions!.call("missions.update", { id: missionId, title: "Coffee timer" });
    });
    await waitFor(async () => expect(await words()).toMatch(/^Coffee timer is ready/));
  });
});

describe("where it stands", () => {
  test("above the messages, also after opening again", async () => {
    await open(projectWith(nameOnly, said(3)));
    await words();
    const first = await conversation().findByText("Message 0");
    expect(greeting()!.compareDocumentPosition(first)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    act(() => showView({ kind: "session", id: "mine" }));
    await waitFor(() => expect(greeting()).toBeNull());
    go();
    expect(await words()).toMatch(/^Tea timer is ready/);
  });

  test("not while older messages are to be loaded", async () => {
    await open(projectWith(nameOnly, said(300)));
    await conversation().findByText("Message 299");
    expect(conversation().queryByText("Message 0")).toBeNull();
    expect(greeting()).toBeNull();
  });

  test("not while the days before are folded", async () => {
    const day = 24 * 60 * 60 * 1000;
    const today = { ...said(1)[0]!, id: "today", text: "Good morning" };
    const { user } = await open(projectWith(nameOnly, [...said(2, 2 * day), today]));
    await conversation().findByText("Good morning");
    expect(greeting()).toBeNull();
    await user.click(conversation().getByRole("button", { name: /2 messages/ }));
    expect(await words()).toMatch(/^Tea timer is ready/);
  });
});

describe("the ways to begin", () => {
  test("one puts its words behind what stands in the box, once, and sends nothing", async () => {
    const { user, source } = await open(projectWith(nameOnly));
    const send = vi.spyOn(source, "send");
    await words();
    await user.type(message(), "The kettle is new.");
    await user.click(start("Make a plan"));
    await waitFor(() => expect(document.activeElement).toBe(message()));
    const written = message().value;
    expect(written).toMatch(
      /^The kettle is new\.\n\nLet’s make a plan for this project together\./,
    );
    expect(message().selectionStart).toBe(written.length);
    act(() => start("Collect ideas").focus());
    await user.click(start("Make a plan"));
    await waitFor(() => expect(document.activeElement).toBe(message()));
    expect(message().value).toBe(written);
    await user.click(start("Collect ideas"));
    await waitFor(() => expect(message().value).toMatch(/\n\nHelp me to collect ideas/));
    expect(sessionDraft(source, "chat").read().text).toBe(message().value);
    expect(send).not.toHaveBeenCalled();
  });

  test("“Add a folder” opens the settings where a folder is chosen, and says first what that means", async () => {
    const { user, source } = await open(projectWith(nameOnly));
    await words();
    await user.click(start("Add a folder"));
    const settings = within(await screen.findByRole("dialog", { name: "Project settings" }));
    const choice = await settings.findByRole("combobox", { name: "Add a folder" });
    await waitFor(() => expect(document.activeElement).toBe(choice));
    const call = vi.spyOn(source.missions!, "call");
    await user.click(choice);
    await user.click(await screen.findByRole("option", { name: /website/ }));
    const use = within(
      await screen.findByRole("dialog", { name: "Let this project use a folder?" }),
    );
    expect(call).not.toHaveBeenCalledWith("missions.update", expect.anything());
    await user.click(use.getByRole("button", { name: "Choose" }));
    await waitFor(() =>
      expect(call).toHaveBeenCalledWith("missions.update", {
        id: missionId,
        folders: ["private", "p2"],
        ifUnchanged: { folders: ["private"] },
      }),
    );
    expect(await settings.findByRole("button", { name: "Remove website" })).toBeTruthy();
    await user.click(settings.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(document.activeElement).toBe(start("Add a folder")));
  });

  test("an archived project has none", async () => {
    await open(projectWith({ ...nameOnly, archivedAt: Date.now() }));
    expect(await words()).toMatch(/whole list\.$/);
    expect(screen.queryByRole("group", { name: "Ways to begin" })).toBeNull();
  });

  test("no folder can be added while the computer is away", async () => {
    const { source } = await open(projectWith(nameOnly));
    await words();
    act(() =>
      source.missions!.sync({
        source: "server",
        live: false,
        machine: null,
        tooOld: false,
        state: { state: "connecting", machine: "local", socket: "demo" },
      }),
    );
    expect(start("Add a folder")).toHaveProperty("disabled", true);
    expect(start("Make a plan")).toHaveProperty("disabled", false);
  });
});

describe("a project without a goal", () => {
  test("the pane says so", async () => {
    const { user } = await open(projectWith(nameOnly));
    await user.click(await screen.findByRole("button", { name: "Open a tab" }));
    await user.click(await screen.findByRole("menuitem", { name: "Rules" }));
    expect(await screen.findByText("There is no goal yet.")).toBeTruthy();
  });

  test("the settings leave its goal empty, and it goes on without an end until it has one", async () => {
    const { user, source } = await open(projectWith(nameOnly));
    const call = vi.spyOn(source.missions!, "call");
    await user.click(await screen.findByRole("button", { name: "Project settings" }));
    await user.click(await screen.findByRole("tab", { name: "Memory" }));
    const goal = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Goal" });
    const end = () => screen.getByRole("switch", { name: "Has no end" });
    expect(goal.value).toBe("");
    expect([end().ariaChecked, end().ariaDisabled]).toEqual(["true", "true"]);
    await user.type(goal, "Boil water");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(end().ariaDisabled).not.toBe("true"));
    expect(call).toHaveBeenCalledWith("missions.update", {
      id: missionId,
      goal: "Boil water",
      ifUnchanged: { goal: "Tea timer" },
    });
    await user.click(end());
    expect(call).toHaveBeenLastCalledWith("missions.update", {
      id: missionId,
      endless: false,
      ifUnchanged: { endless: true },
    });
  });

  test("a folder that is still to be found is asked for after what it means, and gets the focus", async () => {
    const { user } = await open(projectWith(nameOnly));
    await words();
    await user.click(start("Add a folder"));
    const find = await screen.findByRole("button", { name: "Find, make or clone one…" });
    await user.click(find);
    await user.click(await screen.findByRole("button", { name: "Choose" }));
    const add = within(await screen.findByRole("dialog", { name: "Add folder" }));
    await waitFor(() => expect(document.activeElement).toBe(add.getByRole("textbox")));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(find));
  });

  test("its private folder is not in the list and stays with the project", async () => {
    const { user, source } = await open(projectWith({ ...nameOnly, folders: ["private", "p2"] }));
    const call = vi.spyOn(source.missions!, "call");
    await user.click(await screen.findByRole("button", { name: "Project settings" }));
    await user.click(await screen.findByRole("tab", { name: "Places to work" }));
    const out = await screen.findAllByRole("button", { name: /^Remove / });
    expect(out.map((one) => one.ariaLabel)).toEqual(["Remove website"]);
    await user.click(out[0]!);
    expect(call).toHaveBeenLastCalledWith("missions.update", {
      id: missionId,
      folders: ["private"],
      ifUnchanged: { folders: ["private", "p2"] },
    });
  });
});
