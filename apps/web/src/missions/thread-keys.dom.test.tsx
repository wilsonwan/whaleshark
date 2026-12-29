import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { recordedKeys, refusal } from "../commands";
import { writeSavedSetting } from "../saved-settings";
import { openSessionAt } from "../sessions";
import { goBack, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import {
  button,
  chatBox,
  entry,
  everyRow,
  focused,
  idOf,
  isOff,
  listPlace,
  nameOf,
  openProject,
  reply,
  row,
  sourceOf,
  threadPlace,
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
  await user.click(button(/^View/));
  await user.click(screen.getByRole("menuitemradio", { name: grouping }));
  await user.keyboard("{Escape}");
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
      await waitFor(() =>
        expect(focused()).toBe(document.querySelector(`[data-conversation="${name}"] textarea`)),
      );
    }
  };
  const opening = () => everyRow().filter((name) => !["guide", "clean"].includes(name));

  test.each(["State", "Date", "None"])(
    "follow the list over its groups to both ends: %s",
    async (grouping) => {
      const app = await openProject();
      await chooseView(app.user, grouping);
      const [first, ...others] = opening() as [string, ...string[]];
      expect(others.length).toBeGreaterThan(5);
      await app.user.click(row(first));
      await reply();
      await app.user.keyboard(previous);
      expect(shown()).toBe(first);
      await walk(app, others, next);
      await app.user.keyboard(next);
      expect(shown()).toBe(others.at(-1));
      await walk(app, [first, ...others].slice(0, -1).reverse(), previous);
      act(goBack);
      expect(view()).toEqual(listPlace);
    },
  );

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
    await app.user.type(search(), "on ");
    await waitFor(() => expect(everyRow().length).toBeLessThan(6));
    const [first, ...others] = opening() as [string, ...string[]];
    expect(others.length).toBeGreaterThan(0);
    await app.user.click(row(first));
    await reply();
    await walk(app, others, next);
  });

  test("are off in the menu at the end of the list", async () => {
    const app = await openProject();
    const first = everyRow()[0]!;
    await app.user.click(row(first));
    await app.user.click(button("Thread menu"));
    expect(isOff(entry(/^Previous thread/))).toBe(true);
    await app.user.click(entry(/^Next thread/));
    await waitFor(() => expect(shown()).toBe(everyOther(first)));
  });
  const everyOther = (first: string) => ["windows", "sound", "star"].find((name) => name !== first);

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
    expect(focused()).toBe(chatBox());
    expect(send).not.toHaveBeenCalled();
  });

  test("on a row acts on that row, and never on the ticked ones", async () => {
    const { user, send } = await open({});
    await user.hover(row("tray"));
    await user.click(
      document.querySelector<HTMLElement>(
        `[data-thread-row="${idOf("tray")}"] [data-control="tick"]`,
      )!,
    );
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
    expect((await screen.findByRole("alert")).textContent).toContain("It is still at work.");
    expect(view()).toEqual(threadPlace("laptop"));
    expect((await reply()).value).toBe("Half a sentence");
    expect(send).not.toHaveBeenCalled();
  });

  test("on the page of a thread resolves it and stays", async () => {
    const { user, source, send } = await open({});
    act(() => openSessionAt(source, "names"));
    await waitFor(() => expect(view()).toMatchObject({ kind: "session", id: "names" }));
    await user.type(chatBox(), "Half");
    await user.keyboard(resolveKeys);
    await screen.findByText(/^This thread is resolved/);
    expect(view()).toMatchObject({ kind: "session", id: "names" });
    expect(send).not.toHaveBeenCalled();
  });

  test("sends as before where no thread is shown, and while text is composed", async () => {
    const { user, source, send } = await open({});
    act(() => openSessionAt(source, "mine"));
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
