import { resetDrafts, sessionDraft } from "../composer";
import { undoGoBack } from "./store";
import { act, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { failed, ok } from "../sessions";
import { agentWith, allCapabilities } from "../test/agents";
import { createMockSource, renderApp, showView, type MockSource } from "../test/app";
import { project, session, T0 } from "../test/sessions";

beforeEach(() => localStorage.clear());

const sheet = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "plan.txt",
  size: 4,
  kind: "file",
  mediaType: null,
} as const;

const said = (id: string, text: string, attachments?: readonly (typeof sheet)[]) =>
  ({ id, kind: "user", text, time: T0, ...(attachments && { attachments }) }) as const;
const answer = (id: string, text: string) =>
  ({
    id,
    kind: "agent",
    author: "Sample agent",
    model: null,
    text,
    streaming: false,
    time: T0,
  }) as const;

async function start(change?: (source: MockSource) => void, caption = "Fix that") {
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [session("a", { title: "Tunnel" })],
      timelines: {
        a: [
          said("one", "Why does it close?"),
          answer("one-answer", "It sleeps."),
          said("two", caption, [sheet]),
          answer("two-answer", "Fixed."),
        ],
      },
    },
    { agents: [agentWith("sample-ready", allCapabilities)] },
  );
  change?.(source);
  const app = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await screen.findByText("Fixed.");
  return { ...app, source };
}

const box = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: /^Message/ });
const files = () => screen.queryAllByRole("group", { name: /^plan.txt/ });
const shown = (text: string) =>
  within(document.querySelector<HTMLElement>('section[aria-label="Conversation"]')!).queryByText(
    text,
  ) !== null;

async function choose({ user }: Awaited<ReturnType<typeof start>>, message: number, name: string) {
  const menus = await screen.findAllByRole("button", { name: "More" });
  await user.click(menus[message]!);
  await user.click(await screen.findByRole("menuitem", { name: new RegExp(`^${name}`) }));
}

test("a message is edited in the box, and the new one takes its place when it is sent", async () => {
  const app = await start();
  const send = vi.spyOn(app.source, "send");
  await app.user.type(await box(), "and this");
  await choose(app, 1, "Edit and send again");
  const field = await box();
  expect(field.value).toBe("Fix that\nand this");
  await waitFor(() => expect(document.activeElement).toBe(field));
  expect(files()).toHaveLength(2);
  expect(shown("Fixed.")).toBe(true);

  await app.user.clear(field);
  await app.user.type(field, "Explain that{Enter}");
  expect(send).toHaveBeenCalledWith(
    "a",
    "Explain that",
    "start",
    [sheet.id],
    true,
    undefined,
    "two",
  );
  await waitFor(() => expect(shown("Fixed.")).toBe(false));
  expect(shown("Explain that")).toBe(true);
  expect(shown("It sleeps.")).toBe(true);
  expect(screen.queryByText(/^Takes the place/)).toBeNull();
});

test.each(["Fix that", ""])(
  "leaving the edit gives the box back as it was for %j",
  async (caption) => {
    const app = await start(undefined, caption);
    await app.user.type(await box(), "and this");
    await choose(app, 1, "Edit and send again");
    await app.user.click(screen.getByRole("button", { name: "Stop editing" }));
    expect((await box()).value).toBe("and this");
    expect(files()).toHaveLength(1);
    expect(screen.queryByText(/^Takes the place/)).toBeNull();
  },
);

test("an edit that did not go out waits in the box and still takes the message's place", async () => {
  const app = await start();
  const send = vi.spyOn(app.source, "send").mockResolvedValueOnce(failed("Not now"));
  await choose(app, 0, "Edit and send again");
  await app.user.type(await box(), "{Enter}");
  expect(await screen.findByText("Not now")).toBeTruthy();
  expect((await box()).value).toBe("Why does it close?");
  await app.user.type(await box(), "{Enter}");
  expect(send).toHaveBeenLastCalledWith(
    "a",
    "Why does it close?",
    "start",
    [],
    undefined,
    undefined,
    "one",
  );
});

test.each([false, true])(
  "Go back reuses an edited attachment and Undo respects its removal (%s)",
  async (remove) => {
    const app = await start();
    await choose(app, 1, "Edit and send again");
    await app.user.type(await box(), "!");
    await app.user.click(screen.getByRole("button", { name: "Stop editing" }));
    expect(files()).toHaveLength(2);
    await choose(app, 1, "Go back to here");
    const undo = await screen.findByRole("button", { name: "Undo" });
    expect(files()).toHaveLength(1);
    if (remove)
      await app.user.click(screen.getAllByRole("button", { name: "Remove plan.txt" })[0]!);
    await app.user.click(undo);
    await waitFor(() => expect(shown("Fixed.")).toBe(true));
    expect((await box()).value).toBe("Fix that!");
    expect(files()).toHaveLength(remove ? 1 : 2);
  },
);

test("going back puts the words into the box, and undo takes them out again", async () => {
  const app = await start();
  await choose(app, 1, "Go back to here");
  expect(await screen.findByText("Went back")).toBeTruthy();
  expect([shown("Fixed."), shown("It sleeps.")]).toEqual([false, true]);
  expect((await box()).value).toBe("Fix that");
  await app.user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(shown("Fixed.")).toBe(true));
  expect((await box()).value).toBe("");
  expect(screen.queryByText("Went back")).toBeNull();
});

test("going back to the first message can be undone, until a new message is sent", async () => {
  const app = await start();
  await choose(app, 0, "Go back to here");
  expect(await screen.findByText("No messages yet")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  await app.user.type(await box(), " Say why.{Enter}");
  await waitFor(() => expect(screen.queryByText("Went back")).toBeNull());
  expect(shown("Why does it close? Say why.")).toBe(true);
});

test("asks before losing changes whose author is uncertain", async () => {
  const lost = { paths: ["notes.md"], more: 2, token: "t" };
  const app = await start();
  const real = app.source.goBack;
  const goBack = vi.spyOn(app.source, "goBack").mockResolvedValueOnce(ok(lost));
  await choose(app, 1, "Go back to here");
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByText("Whaleshark cannot tell who made these changes")).toBeTruthy();
  expect(within(dialog).getByText("notes.md")).toBeTruthy();
  expect(within(dialog).getByText("and 2 more")).toBeTruthy();
  expect(shown("Fixed.")).toBe(true);
  goBack.mockImplementation(real);
  await app.user.click(within(dialog).getByRole("button", { name: "Go back" }));
  expect(goBack).toHaveBeenLastCalledWith("a", "two", { confirmed: "t" });
  expect(await screen.findByText("Went back")).toBeTruthy();

  const undo = vi.spyOn(app.source, "undoGoBack").mockResolvedValueOnce(ok(lost));
  await app.user.click(screen.getByRole("button", { name: "Undo" }));
  const again = await screen.findByRole("dialog");
  await app.user.click(within(again).getByRole("button", { name: "Keep all files as they are" }));
  expect(undo).toHaveBeenLastCalledWith("a", { keepFiles: true });
});

test("a copy opens with the conversation up to the answer", async () => {
  const app = await start();
  await choose(app, 0, "New session from here");
  await waitFor(() => expect(shown("Fixed.")).toBe(false));
  expect(shown("It sleeps.")).toBe(true);
  expect(screen.getAllByText("Copy of Tunnel").length).toBeGreaterThan(0);
});

test("says why it could not go back, and offers only what the server can do", async () => {
  const app = await start((source) => {
    vi.spyOn(source, "sessionPoints").mockResolvedValue(
      ok([{ item: "two", edit: true, goBack: "conversation", copy: false }]),
    );
    vi.spyOn(source, "goBack").mockResolvedValue(failed("Another session works here."));
  });
  expect(await screen.findAllByRole("button", { name: "More" })).toHaveLength(1);
  await app.user.click(screen.getByRole("button", { name: "More" }));
  const menu = await screen.findByRole("menu");
  expect(within(menu).queryByText("New session from here")).toBeNull();
  expect(within(menu).getByText("The files stay as they are")).toBeTruthy();
  await app.user.click(within(menu).getByText("Go back to here"));
  expect(await screen.findByText("Another session works here.")).toBeTruthy();
  expect(shown("Fixed.")).toBe(true);
});

test("says before going back that the files change too", async () => {
  const app = await start();
  await app.user.click((await screen.findAllByRole("button", { name: "More" }))[1]!);
  const menu = await screen.findByRole("menu");
  expect(within(menu).getByText("Also undoes the changes to files")).toBeTruthy();
});

test("starting the same agent anew removes the earlier message actions immediately", async () => {
  const { source } = await start();
  expect(await screen.findAllByRole("button", { name: "More" })).toHaveLength(2);
  await act(async () => {
    await source.switchAgent("a", "sample-ready", false);
  });
  await screen.findByText("Started the agent anew");
  expect(shown("Fixed.")).toBe(true);
  expect(screen.queryAllByRole("button", { name: "More" })).toHaveLength(0);
  expect(await source.sessionPoints("a")).toEqual(ok([]));
  const refresh = vi.spyOn(source, "sessionPoints").mockResolvedValue(failed("Not now"));
  await act(async () => {
    await source.send("a", "Next", "start");
  });
  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(screen.queryAllByRole("button", { name: "More" })).toHaveLength(0);
});

test.each(["here", "on the phone"])(
  "starting anew %s keeps the edited draft and its file for a new message",
  async (where) => {
    const app = await start();
    const send = vi.spyOn(app.source, "send");
    await choose(app, 1, "Edit and send again");
    await app.user.type(await box(), " please");
    if (where === "on the phone") {
      await act(async () => {
        await app.source.switchAgent("a", "sample-ready", false);
      });
    } else {
      await app.user.click(screen.getByRole("button", { name: "Session menu" }));
      await app.user.click(await screen.findByRole("menuitem", { name: "Start the agent anew" }));
      await app.user.click(await screen.findByRole("button", { name: "Start anew" }));
    }
    await screen.findByText("Started the agent anew");
    expect(screen.queryByText(/^Takes the place/)).toBeNull();
    await app.user.type(await box(), "{Enter}");
    expect(send).toHaveBeenCalledWith("a", "Fix that please", "start", [sheet.id], true, undefined);
    expect(shown("Fixed.")).toBe(true);
  },
);

test.each(["send", "clear"])("undo keeps a retyped first line after %s", async (action) => {
  const app = await start(undefined, "Continue");
  await choose(app, 1, "Go back to here");
  const field = await box();
  if (action === "send") await app.user.type(field, "{Enter}");
  else await app.user.clear(field);
  await waitFor(() => expect(field.value).toBe(""));
  await app.user.type(field, "Continue{Shift>}{Enter}{/Shift}Only run tests");
  await choose(app, 0, "Go back to here");
  await app.user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(field.value).toBe("Continue\nOnly run tests"));
});

test("going back past an edit keeps its words and file for a new message", async () => {
  const app = await start();
  const send = vi.spyOn(app.source, "send");
  await choose(app, 1, "Edit and send again");
  await app.user.type(await box(), " please");
  await choose(app, 0, "Go back to here");
  await app.user.type(await box(), "{Enter}");
  expect(send).toHaveBeenCalledWith(
    "a",
    "Why does it close?\nFix that please",
    "start",
    [sheet.id],
    true,
    undefined,
  );
});

test("undo removes a restored file without a caption and keeps the new words", async () => {
  const app = await start(undefined, "");
  const field = await box();
  await app.user.type(field, "New words{Enter}");
  await choose(app, 2, "Go back to here");
  await app.user.type(field, "{Enter}");
  await waitFor(() => expect(field.value).toBe(""));
  await app.user.type(field, "New words");
  await choose(app, 1, "Go back to here");
  await app.user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(shown("Fixed.")).toBe(true));
  expect((await box()).value).toBe("New words");
  expect(files()).toHaveLength(1);
});

test("undo keeps pasted words that replace the whole restoration", async () => {
  const app = await start(undefined, "Continue");
  await choose(app, 1, "Go back to here");
  const field = await box();
  field.select();
  await app.user.paste("Continue\nOnly run tests");
  expect(field.value).toBe("Continue\nOnly run tests");
  await app.user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(shown("Fixed.")).toBe(true));
  expect(field.value).toBe("Continue\nOnly run tests");
});

test.each(["type", "paste"])("Stop editing keeps a replaced first line (%s)", async (how) => {
  const app = await start(undefined, "Continue");
  await choose(app, 1, "Edit and send again");
  const field = await box();
  if (how === "type") {
    await app.user.clear(field);
    await app.user.type(field, "Continue{Shift>}{Enter}{/Shift}Only run tests");
  } else {
    field.select();
    await app.user.paste("Continue\nOnly run tests");
  }
  await app.user.click(screen.getByRole("button", { name: "Stop editing" }));
  expect(field.value).toBe("Continue\nOnly run tests");
  expect(files()).toHaveLength(2);
});

test("cancelling another edit leaves Undo in charge of the restored words and file", async () => {
  const app = await start();
  await choose(app, 1, "Go back to here");
  await choose(app, 0, "Edit and send again");
  await app.user.click(screen.getByRole("button", { name: "Stop editing" }));
  expect((await box()).value).toBe("Fix that");
  await app.user.click(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(shown("Fixed.")).toBe(true));
  expect((await box()).value).toBe("");
  expect(files()).toHaveLength(1);
});

test("undo after reopening removes the returned words and files", async () => {
  const app = await start();
  await choose(app, 1, "Go back to here");
  await screen.findByText("Went back");
  app.unmount();
  resetDrafts();
  const source = { ...app.source };
  const draft = sessionDraft(source, "a");
  expect(draft.read().text).toBe("Fix that");
  expect(draft.read().chips).toHaveLength(1);
  await undoGoBack(source, "a");
  expect(draft.read().text).toBe("");
  expect(draft.read().chips).toHaveLength(0);
});

test("undoing a different device's Go back keeps the earlier draft", async () => {
  const app = await start();
  await choose(app, 1, "Go back to here");
  await screen.findByText("Went back");
  app.unmount();
  resetDrafts();
  const source = { ...app.source };
  await source.undoGoBack("a");
  await source.goBack("a", "one");
  await undoGoBack(source, "a");
  expect(sessionDraft(source, "a").read().text).toBe("Fix that");
});

test("cancelling an earlier edit still lets Undo take back the returned message", async () => {
  const app = await start();
  await choose(app, 1, "Go back to here");
  await screen.findByText("Went back");
  await choose(app, 0, "Edit and send again");
  await app.user.click(screen.getByRole("button", { name: "Stop editing" }));
  expect((await box()).value).toBe("Fix that");
  await app.user.click(screen.getByRole("button", { name: "Undo" }));
  await waitFor(() => expect(shown("Fixed.")).toBe(true));
  expect((await box()).value).toBe("");
  expect(sessionDraft(app.source, "a").read().chips).toHaveLength(0);
});
