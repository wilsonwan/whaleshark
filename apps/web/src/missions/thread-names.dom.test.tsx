import { act, screen, waitFor } from "@testing-library/react";
import { errorCode, maxTitleLength } from "@whaleshark/protocol";
import { beforeEach, describe, expect, test } from "vite-plus/test";
import { useFastClock } from "../test/fast-clock";
import { busyFriends } from "../test/missions";
import {
  button,
  dotsOf,
  entry,
  failure,
  failures,
  focused,
  menuOpened,
  openProject,
  reply,
  row,
  sourceOf,
  thread,
  threadPlace,
} from "../test/project-threads";
import { createMockSource } from "../test/sessions";

beforeEach(useFastClock);

const field = () => screen.findByRole<HTMLInputElement>("textbox", { name: "Name of the thread" });
const noField = () => screen.queryByRole("textbox", { name: "Name of the thread" });
const nameInRow = (name: string) => row(name).getAttribute("aria-label");

describe("a new name in the row", () => {
  test("is saved with Enter, and shows in the row, the chat and the bar of the thread", async () => {
    const { user, openMenu } = await openProject();
    await openMenu("invite");
    await user.keyboard("r");
    const input = await field();
    expect(input.value).toBe("Invite a friend by link");
    await waitFor(() => expect(focused()).toBe(input));
    expect(input.selectionEnd).toBe(input.value.length);
    await user.keyboard("Links for friends{Enter}");
    await waitFor(() => expect(noField()).toBeNull());
    await waitFor(() => expect(nameInRow("invite")).toContain("Links for friends"));
    await waitFor(() => expect(row("invite").parentElement!.contains(focused())).toBe(true));
    expect(button(/^Started the thread Links for friends/)).toBeTruthy();
    await user.click(row("invite"));
    await reply();
    expect(thread().getByRole("button", { name: "Links for friends" })).toBeTruthy();
  });

  test("begins with F2, and Escape, an empty name and the same name change nothing", async () => {
    const { user } = await openProject();
    for (const keys of ["Another{Escape}", "{Delete}{Enter}", "{Enter}"]) {
      act(() => row("names").focus());
      await user.keyboard("{F2}");
      await field();
      await user.keyboard(keys);
      await waitFor(() => expect(noField()).toBeNull());
      await waitFor(() => expect(focused()).toBe(row("names")));
      expect(nameInRow("names")).toContain("Short names for computers");
    }
  });

  test("is saved when the field is left, and takes no more than a title of a session", async () => {
    const { user } = await openProject();
    act(() => row("names").focus());
    await user.keyboard("{F2}");
    const input = await field();
    await user.click(input);
    await user.clear(input);
    await user.paste("n".repeat(maxTitleLength + 20));
    expect(input.value).toHaveLength(maxTitleLength);
    act(() => input.blur());
    await waitFor(() => expect(nameInRow("names")).toContain("n".repeat(maxTitleLength)));
  });

  test("keeps what was typed when the name changed elsewhere, with the new one beside it", async () => {
    const { user, source } = await openProject();
    act(() => row("names").focus());
    await user.keyboard("{F2}");
    await field();
    await user.keyboard("Mine");
    await act(() => source.rename("names", "Theirs", "Short names for computers"));
    await user.keyboard("{Enter}");
    expect((await field()).value).toBe("Mine");
    await waitFor(() => expect(screen.getByText(/Theirs/)).toBeTruthy());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(nameInRow("names")).toContain("Mine"));
  });

  test("says the words of the server when it refuses", async () => {
    const { sample, mission } = busyFriends();
    const source = createMockSource(sample, {
      missions: [mission],
      gate: (action) =>
        action === "rename"
          ? { message: "The disk is full.", code: errorCode.internal }
          : undefined,
    });
    const { user } = await openProject({ source });
    act(() => row("names").focus());
    await user.keyboard("{F2}");
    await field();
    await user.keyboard("Another{Enter}");
    const alert = await failure();
    expect(alert.textContent).toContain("“Short names for computers”: The disk is full.");
    expect(nameInRow("names")).toContain("Short names for computers");
  });

  test("counts for the thread also when its session had another title", async () => {
    const source = sourceOf(({ sample }) => {
      sample.sessions.find(({ id }) => id === "names")!.title = "Its own title";
    });
    const { user } = await openProject({ source });
    act(() => row("names").focus());
    await user.keyboard("{F2}");
    expect((await field()).value).toBe("Short names for computers");
    await user.keyboard("Its own title{Enter}");
    await waitFor(() => expect(nameInRow("names")).toContain("Its own title"));
    expect(failures()).toEqual([]);
  });
});

test("the name in the bar of the open thread turns into a field, and gets the focus back", async () => {
  const { user, source } = await openProject({ at: threadPlace("names") });
  await reply();
  await user.click(thread().getByRole("button", { name: "Short names for computers" }));
  await field();
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(focused()).toBe(thread().getByRole("button", { name: "Short names for computers" })),
  );
  await user.click(button("Thread menu"));
  await menuOpened();
  await user.click(entry(/^Rename/));
  await waitFor(async () => expect(focused()).toBe(await field()));
  await user.keyboard("Names of three letters{Enter}");
  await waitFor(() =>
    expect(focused()).toBe(thread().getByRole("button", { name: "Names of three letters" })),
  );
  const session = source.getState()!.sessions.find(({ id }) => id === "names")!;
  expect(session.title).toBe("Names of three letters");
});

test("a suggested name is given at once, and Undo brings the old one back", async () => {
  const { user, openMenu } = await openProject();
  await openMenu("names");
  await user.click(entry("Suggest a new name"));
  const notice = await screen.findByText(/^Renamed to “.+”\.$/);
  const name = notice.textContent!.slice("Renamed to “".length, -"”.".length);
  expect(nameInRow("names")).toContain(name);
  await user.click(button("Undo"));
  await waitFor(() => expect(nameInRow("names")).toContain("Short names for computers"));
  await waitFor(() => expect(focused()).toBe(row("names")));
  expect(dotsOf("names")).toBeTruthy();
});
