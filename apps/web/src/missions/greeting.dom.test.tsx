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
      /^The coordinator of Tea timer first looks at the goal, and suggests where to begin\. Nothing starts before you say so\. You can write at any time\.$/,
    ],
    [{ opening: "begins", standIn: ["goal"] }, /first looks at the folders, and/],
    [{ opening: "begins" }, /first looks at the goal and the folders, and/],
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

  test("“Add a folder” opens the change of the project with the menu of the context", async () => {
    const { user, source } = await open(projectWith(nameOnly));
    await words();
    await user.click(start("Add a folder"));
    const change = within(await screen.findByRole("dialog", { name: "Change the project" }));
    await user.click(await screen.findByRole("menuitem", { name: "Folder" }));
    await user.click(await screen.findByRole("button", { name: "Choose" }));
    const list = within(await screen.findByRole("dialog", { name: "Add a folder" }));
    await user.click(list.getByRole("button", { name: "website" }));
    const call = vi.spyOn(source.missions!, "call");
    await user.click(change.getByRole("button", { name: "Save" }));
    expect(call).toHaveBeenCalledWith("missions.update", {
      id: missionId,
      folders: ["p2"],
      ifUnchanged: { folders: ["private"] },
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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

  async function change(source: ReturnType<typeof createMockSource>) {
    const app = await open(source);
    await app.user.click(await screen.findByRole("button", { name: "Project menu" }));
    await app.user.click(await screen.findByRole("menuitem", { name: "Change the project" }));
    const goal = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Goal" });
    const call = vi.spyOn(app.source.missions!, "call");
    const save = () => app.user.click(screen.getByRole("button", { name: "Save" }));
    return { ...app, goal, call, save };
  }

  test("its goal may stay empty, and is not sent", async () => {
    const { user, goal, call, save } = await change(projectWith(nameOnly));
    expect(goal.value).toBe("");
    expect(screen.getByRole("switch", { name: "Has no end" }).ariaDisabled).toBe("true");
    expect(screen.queryByRole("button", { name: /^Take out/ })).toBeNull();
    const name = screen.getByRole("textbox", { name: "Name" });
    await user.clear(name);
    await user.type(name, "Coffee timer");
    await save();
    expect(call).toHaveBeenCalledWith("missions.update", {
      id: missionId,
      title: "Coffee timer",
      ifUnchanged: { title: "Tea timer" },
    });
  });

  test("a goal that is given is sent beside the one the server had", async () => {
    const { user, goal, call, save } = await change(projectWith(nameOnly));
    await user.type(goal, "Boil water");
    await user.click(screen.getByRole("switch", { name: "Has no end" }));
    await save();
    expect(call).toHaveBeenCalledWith("missions.update", {
      id: missionId,
      goal: "Boil water",
      endless: false,
      ifUnchanged: { goal: "Tea timer", endless: true },
    });
  });

  test("the private folder stays out of the list and of what is sent", async () => {
    const { user, call, save } = await change(
      projectWith({ ...nameOnly, folders: ["private", "p1"] }),
    );
    const out = screen.getAllByRole("button", { name: /^Take out/ });
    expect(out.map((one) => one.ariaLabel)).toEqual(["Take out whale"]);
    await user.click(out[0]!);
    await save();
    expect(call).toHaveBeenCalledWith("missions.update", {
      id: missionId,
      folders: ["private"],
      ifUnchanged: { folders: ["private", "p1"] },
    });
  });

  test("a goal and a folder that were given are still needed", async () => {
    const { user, goal, call, save } = await change(projectWith({ opening: "waits" }));
    await user.clear(goal);
    await user.click(screen.getByRole("button", { name: "Take out whale" }));
    await save();
    expect(screen.getByText("Say what the goal is.")).toBeTruthy();
    expect(screen.getByText("Choose a folder to work in.")).toBeTruthy();
    expect(document.activeElement).toBe(goal);
    expect(call).not.toHaveBeenCalled();
  });
});
