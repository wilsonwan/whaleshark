import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { recordedKeys, refusal } from "../commands";
import { writeSavedSetting } from "../saved-settings";
import { goBack, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import {
  button,
  chatBox,
  entry,
  everyRow,
  failure,
  focused,
  isOff,
  listPlace,
  menuOpened,
  nameOf,
  openProject,
  pressControl,
  reply,
  row,
  sourceOf,
  threadPlace,
  tickOf,
  view,
} from "../test/project-threads";

beforeEach(useFastClock);

const next = "{Alt>}{PageDown}{/Alt}";
const previous = "{Alt>}{PageUp}{/Alt}";
const resolveKeys = "{Control>}{Alt>}{Enter}{/Alt}{/Control}";
const shown = () => {
  const now = view();
  return now.kind === "mission" && now.thread !== undefined ? nameOf(now.thread) : null;
};
const search = () => screen.getByRole("searchbox", { name: "Search threads" });
const chooseView = async (
  user: Awaited<ReturnType<typeof openProject>>["user"],
  grouping: string,
) => {
  await user.click(button("View of the threads"));
  await user.click(await screen.findByRole("menuitem", { name: /^Group by/ }));
  await user.click(await screen.findByRole("menuitemradio", { name: grouping }));
  await user.keyboard("{Escape}{Escape}");
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
};

describe("the next and the previous thread", () => {
  const walk = async (
    { user }: Awaited<ReturnType<typeof openProject>>,
    names: readonly string[],
    keys: string,
  ) => {
    for (const name of names) {
      await user.keyboard(keys);
      await waitFor(() => expect(shown()).toBe(name));
      await waitFor(async () => expect(focused()).toBe(await reply()));
    }
  };
  /** The rows that open something, in the order of the list. */
  const opening = () => everyRow().filter((name) => !/^(guide|clean|done\d+)$/.test(name));

  describe.each(["State", "Date", "None"])("follow the list over its groups: %s", (grouping) => {
    const openAt = async (end: 0 | -1) => {
      const app = await openProject();
      await chooseView(app.user, grouping);
      const names = opening();
      expect(names.length).toBeGreaterThan(6);
      await app.user.click(row(names.at(end)!));
      await reply();
      return { app, names };
    };

    test("down to the last one", async () => {
      const { app, names } = await openAt(0);
      await app.user.keyboard(previous);
      expect(shown()).toBe(names[0]);
      await walk(app, names.slice(1), next);
      await app.user.keyboard(next);
      expect(shown()).toBe(names.at(-1));
    });

    test("up to the first one, and back to the list at once", async () => {
      const { app, names } = await openAt(-1);
      await walk(app, names.slice(0, -1).reverse(), previous);
      act(goBack);
      expect(view()).toEqual(listPlace);
    });
  });

  test("leave out a folded group, and start from the place of a thread that is not shown", async () => {
    const app = await openProject();
    const rows = opening();
    await app.user.click(button(/^Working/));
    act(() => showView(threadPlace("laptop")));
    await reply();
    const after = rows[rows.indexOf("laptop") + 1]!;
    await walk(app, [after], next);
    await walk(app, [rows[rows.indexOf("laptop") - 1]!], previous);
  });

  test("keep to the words of the search", async () => {
    const app = await openProject();
    await app.user.type(search(), "the ");
    await waitFor(() => expect(everyRow()).not.toContain("names"));
    const [first, ...others] = opening() as [string, ...string[]];
    expect(others.length).toBeGreaterThan(0);
    await app.user.click(row(first));
    await reply();
    await walk(app, others, next);
  });

  test("are off in the menu at the end of the list", async () => {
    const app = await openProject();
    const [first, second] = everyRow() as [string, string];
    await app.user.click(row(first));
    await app.user.click(button("Thread menu"));
    await menuOpened();
    expect(isOff(entry(/^Previous thread/))).toBe(true);
    await app.user.click(entry(/^Next thread/));
    await waitFor(() => expect(shown()).toBe(second));
  });

  test("do nothing while no thread is open beside the chat", async () => {
    const { user } = await openProject();
    await user.keyboard(next);
    expect(view()).toEqual(listPlace);
  });
});

describe("Ctrl+Alt+Enter", () => {
  const sent = (source: ReturnType<typeof sourceOf>) => vi.spyOn(source, "send");
  const open = async (at: Parameters<typeof openProject>[0]) => {
    const app = await openProject(at);
    return { ...app, send: sent(app.source) };
  };

  test("in the message box of the thread resolves it, and in that of the chat too", async () => {
    const source = sourceOf();
    const send = sent(source);
    const { user } = await openProject({ source, at: threadPlace("names") });
    await user.type(await reply(), "Half a sentence");
    await user.keyboard(resolveKeys);
    await waitFor(() => expect(view()).toEqual(listPlace));
    act(() => showView(threadPlace("names")));
    expect((await reply()).value).toBe("Half a sentence");
    await user.click(await reply());
    await user.keyboard(resolveKeys);
    await waitFor(() => expect(screen.queryByText(/^This thread is resolved/)).toBeNull());
    await user.type(chatBox(), "To the coordinator");
    await user.keyboard(resolveKeys);
    await waitFor(() => expect(view()).toEqual(listPlace));
    expect(chatBox().value).toBe("To the coordinator");
    await waitFor(() => expect(focused()).toBeInstanceOf(HTMLButtonElement));
    expect(everyRow()).toContain(nameOf((focused() as HTMLElement).dataset.thread!));
    expect(send).not.toHaveBeenCalled();
  });

  test("on a row acts on that row, and never on the ticked ones", async () => {
    const { user, send } = await open({});
    await pressControl(user, "tray", tickOf);
    act(() => row("names").focus());
    await user.keyboard(resolveKeys);
    await waitFor(() => expect(row("names")).toBeNull());
    expect(row("tray")).toBeTruthy();
    expect(send).not.toHaveBeenCalled();
  });

  test("on a thread that works says why not, and sends nothing", async () => {
    const { user, send } = await open({ at: threadPlace("laptop") });
    await user.type(await reply(), "Half a sentence");
    await user.keyboard(resolveKeys);
    expect((await failure()).textContent).toContain("It is still at work.");
    expect(view()).toEqual(threadPlace("laptop"));
    expect((await reply()).value).toBe("Half a sentence");
    expect(send).not.toHaveBeenCalled();
  });

  test("on the page of a thread resolves it and stays", async () => {
    const { user, send } = await open({});
    act(() => showView({ kind: "session", id: "names" }));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "names" }));
    await user.type(chatBox(), "Half");
    await user.keyboard(resolveKeys);
    await screen.findByText(/^This thread is resolved/);
    expect(view()).toMatchObject({ kind: "session", id: "names" });
    expect(send).not.toHaveBeenCalled();
  });

  test("sends as before where no thread is shown, and while text is composed", async () => {
    const { user, send } = await open({});
    act(() => showView({ kind: "session", id: "mine" }));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "mine" }));
    await user.type(chatBox(), "Go on");
    await user.keyboard(resolveKeys);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    act(() => showView(threadPlace("names")));
    await user.type(await reply(), "Half");
    fireEvent.keyDown(await reply(), {
      key: "Enter",
      ctrlKey: true,
      altKey: true,
      isComposing: true,
    });
    await act(() => vi.advanceTimersByTimeAsync(50));
    expect(view()).toEqual(threadPlace("names"));
    expect(screen.queryByText(/^This thread is resolved/)).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("can be changed and chosen again", async () => {
    const { user } = await openProject({ at: threadPlace("names") });
    act(() => writeSavedSetting("keyboard.shortcuts", { "thread.resolve": "Ctrl+Alt+R" }));
    await reply();
    await user.keyboard("{Control>}{Alt>}r{/Alt}{/Control}");
    await waitFor(() => expect(view()).toEqual(listPlace));
    const event = { key: "Enter", code: "Enter", ctrlKey: true, altKey: true } as KeyboardEvent;
    expect(refusal(recordedKeys(event)!)).toBeUndefined();
    act(() => writeSavedSetting("keyboard.shortcuts", {}));
  });
});

test("the palette has the three commands, with the words for a resolved thread", async () => {
  const { user } = await openProject({ at: threadPlace("pairing") });
  await reply();
  const find = async (words: string) => {
    await user.keyboard("{Control>}k{/Control}");
    const palette = within(await screen.findByRole("dialog", { name: "Command palette" }));
    await user.type(palette.getByRole("combobox"), words);
    return palette;
  };
  const palette = await find("thread");
  await palette.findByRole("option", { name: /^Previous thread/ });
  expect(palette.getByRole("option", { name: /^Next thread/ })).toBeTruthy();
  await user.click(palette.getByRole("option", { name: /^Open the thread again/ }));
  await waitFor(() => expect(screen.queryByText(/^This thread is resolved/)).toBeNull());
  await user.click(await (await find("resolve the")).findByRole("option", { name: /^Resolve/ }));
  await waitFor(() => expect(view()).toEqual(listPlace));
});
