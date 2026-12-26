import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { SessionLinks } from "@whaleshark/protocol";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { createMockForgeSource } from "../forge/mock-source";
import { currentView, getHistory } from "../history/history";
import { sampleLinks } from "../sessions/sample-links";
import { failed } from "../sessions";
import { openSession, repositoryOf, showPullRequestTab, startGit } from "../test/git";
import { updateLayout, withTools } from "../layout/layout";
import { restoreRealTimers } from "../test/timers";
import { undoTime } from "./LinksList";

afterEach(() => {
  restoreRealTimers();
  vi.restoreAllMocks();
});

const none: SessionLinks = { pulls: [], issues: [], stacks: [] };

async function start(change: (links: SessionLinks) => SessionLinks = (links) => links) {
  const app = startGit();
  app.sessions.setLinks("s1", change(sampleLinks(Date.now())));
  act(() => updateLayout((state) => withTools(state, false)));
  await openSession("s1");
  await showPullRequestTab();
  return app;
}
const list = (name: RegExp) => screen.getByRole("list", { name });
const rows = (element: HTMLElement) =>
  [...element.querySelectorAll<HTMLElement>("[data-link]")].map((row) => row.ariaLabel);
const press = async (button: HTMLElement) => {
  await act(async () => {
    fireEvent.click(button);
  });
};
const row = (number: number) => screen.getByRole("button", { name: new RegExp(`^#${number} `) });
const watch = (number: number) =>
  screen.getByRole("button", { name: `Watch pull request #${number}` });
const pressed = (number: number) => watch(number).getAttribute("aria-pressed");
const choose = async (number: number, action: string) => {
  await press(screen.getByRole("button", { name: `Actions for #${number}` }));
  await press(await screen.findByRole("menuitem", { name: action }));
};
const back = () => screen.getByRole("button", { name: "All pull requests and issues" });

test("several pull requests show as a list, with the top of a stack first and its bottom last, and the issues after them", async () => {
  await start();
  const pulls = await screen.findByRole("list", { name: "Pull requests, 4" });
  expect(rows(pulls)).toEqual([
    "#102 Show the tunnel's state in the status bar, open, 1 check failed, layer 2 of 2",
    "#100 Reconnect the tunnel, open, 1 check running, watching, layer 1 of 2",
    "#97 Keep the SSH key prompt on top, open, checks passed, approved, ready to merge",
    "#91 Log why a tunnel closed, merged",
  ]);
  expect(rows(list(/^Stack on develop/))).toHaveLength(2);
  expect(rows(list(/^Issues/))).toEqual([
    "#88 The tunnel stays down after the laptop wakes, issue, open",
  ]);
  expect(screen.queryByRole("button", { name: "Watch pull request #91" })).toBeNull();
});

test("several pull requests share one icon with the count and state in its description", async () => {
  await start();
  const words = "4 pull requests, failed checks or conflicts";
  expect(screen.queryByRole("button", { name: "Show " + words })).toBeNull();
  const mark = within(screen.getByRole("list", { name: "Sessions" })).getByTitle(words);
  expect(mark.textContent).toBe("");
  expect(mark.querySelectorAll("[data-icon]")).toHaveLength(1);
  const entry = mark.closest("button")!;
  expect(document.getElementById(entry.getAttribute("aria-describedby")!)?.textContent).toContain(
    words,
  );
  expect(mark.className).toContain("text-github-closed");
});

test("one pull request opens directly, and has the issues one press away", async () => {
  await start((links) => ({ ...links, pulls: links.pulls.slice(0, 1), stacks: [] }));
  expect(screen.queryByRole("list", { name: /^Pull requests/ })).toBeNull();
  await press(screen.getByRole("button", { name: "1 issue" }));
  expect(rows(await screen.findByRole("list", { name: "Issues, 1" }))).toHaveLength(1);
  const only = screen.getByRole("button", { name: "Back to the pull request" });
  expect(document.activeElement).toBe(only);
  await press(only);
  expect(screen.queryByRole("list", { name: /^Issues/ })).toBeNull();
});

test("an issue alone puts no icon in the session list", async () => {
  await start((links) => ({ ...none, issues: links.issues }));
  const sessions = screen.getByRole("list", { name: "Sessions" });
  expect(sessions.querySelector("[data-icon=open]")).toBeNull();
  expect(sessions.textContent).not.toContain("#");
  expect(screen.getByRole("button", { name: "1 issue" })).toBeTruthy();
});

test("a session whose server keeps one pull request shows no list, count or link form", async () => {
  startGit();
  act(() => updateLayout((state) => withTools(state, false)));
  await openSession("s1");
  await showPullRequestTab();
  expect(await screen.findByText("No pull request")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /issue|Link/ })).toBeNull();
});

test("choosing one shows it with its own watch, and the way back returns the focus to its row", async () => {
  const { sessions } = await start();
  await screen.findByRole("list", { name: /^Pull requests/ });
  await press(row(97));
  expect(document.activeElement).toBe(back());
  const region = within(screen.getByRole("region", { name: "Pull request" }));
  expect(region.getByText("tunnel-97 → main")).toBeTruthy();
  const toggle = region.getByRole("switch", { name: "Watch pull request #97" });
  await press(toggle);
  await waitFor(() => expect(region.getByText("Watching.")).toBeTruthy());
  const main = sessions.getState()!.sessions.find(({ id }) => id === "s1")!.pullRequest;
  expect(main).toMatchObject({ number: 100, watch: { state: "on" } });
  await press(back());
  expect(document.activeElement).toBe(row(97));
  expect([pressed(97), pressed(100)]).toEqual(["true", "true"]);
});

test("one the project's Forge has shows as its Forge view", async () => {
  const forge = createMockForgeSource("p1", "s1");
  const item = await forge.pullRequest({ number: 100 });
  if (!item.ok) throw Error(item.failure.message);
  const { repository: destination } = item.value;
  const { owner, name } = destination;
  const app = startGit({ repositories: { s1: repositoryOf({ destination }) } });
  app.sessions.forge = () => forge;
  const links = sampleLinks(Date.now());
  const pulls = links.pulls.map((pull) => ({
    ...pull,
    repository: { ...pull.repository, owner, name },
    url: `https://github.com/${owner}/${name}/pull/${pull.number}`,
  }));
  app.sessions.setLinks("s1", { ...links, pulls });
  act(() => updateLayout((state) => withTools(state, false)));
  await openSession("s1");
  await showPullRequestTab();
  await screen.findByRole("list", { name: /^Pull requests/ });
  await press(row(100));
  const region = await screen.findByRole("region", { name: "Pull request #100 on GitHub" });
  expect(within(region).getByRole("switch", { name: "Watch pull request #100" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
  await press(back());
  expect(rows(list(/^Pull requests/))).toHaveLength(4);
});

test("two are watched at once, unlinking one leaves the other's watch, and Undo brings it back watched", async () => {
  await start();
  await screen.findByRole("list", { name: /^Pull requests/ });
  await press(watch(97));
  await waitFor(() => expect([pressed(97), pressed(100)]).toEqual(["true", "true"]));
  await choose(97, "Unlink");
  await waitFor(() => expect(list(/^Pull requests, 3/)).toBeTruthy());
  expect(pressed(100)).toBe("true");
  expect(document.activeElement?.textContent).toBe("Pull requests and issues");
  await press(await screen.findByRole("button", { name: "Undo" }));
  await waitFor(() => expect(pressed(97)).toBe("true"));
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  await press(watch(100));
  await waitFor(() => expect([pressed(97), pressed(100)]).toEqual(["true", "false"]));
});

test.each(["just opened", "back from one of them", "showing one that is gone"])(
  "with two pull requests and the tab %s, unlinking one keeps the list with its Undo, which brings it back",
  async (when) => {
    const all = sampleLinks(Date.now());
    const two = { ...all, pulls: all.pulls.filter(({ number }) => [100, 102].includes(number)) };
    const gone = when === "showing one that is gone";
    const { sessions } = await start(() => (gone ? all : two));
    await screen.findByRole("list", { name: /^Pull requests/ });
    if (when !== "just opened") await press(row(gone ? 97 : 100));
    if (gone) act(() => sessions.setLinks("s1", two));
    else if (when !== "just opened") await press(back());
    await screen.findByRole("list", { name: "Pull requests, 2" });
    await choose(102, "Unlink");
    await screen.findByRole("list", { name: "Pull requests, 1" });
    const heading = screen.getByRole("heading", { name: "Pull requests and issues" });
    expect(document.activeElement).toBe(heading);
    await press(screen.getByRole("button", { name: "Undo" }));
    await screen.findByRole("list", { name: "Pull requests, 2" });
    expect(row(102)).toBeTruthy();
    expect(document.activeElement).toBe(heading);
  },
);

test("Undo goes away after a while, and a failed unlink says why and keeps the row", async () => {
  const { sessions } = await start();
  await screen.findByRole("list", { name: /^Pull requests/ });
  const { links } = sessions;
  sessions.links = async (method, params) =>
    method === "links.remove" ? failed("The server is busy.") : links(method, params);
  await choose(88, "Unlink");
  expect((await screen.findByText("The server is busy.")).closest("[role=alert]")).toBeTruthy();
  expect(row(88)).toBeTruthy();
  sessions.links = links;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"], shouldAdvanceTime: true });
  await choose(88, "Unlink");
  expect(await screen.findByText("Unlinked #88.")).toBeTruthy();
  act(() => {
    vi.advanceTimersByTime(undoTime);
  });
  expect(screen.queryByText("Unlinked #88.")).toBeNull();
  expect(screen.queryByRole("list", { name: /^Issues/ })).toBeNull();
});

test("a number or an address links another, and a wrong one says so and stays in the field", async () => {
  await start();
  await screen.findByRole("list", { name: /^Pull requests/ });
  const form = within(screen.getByRole("form", { name: "Link a pull request or issue" }));
  const field = form.getByRole<HTMLInputElement>("textbox", { name: "Number or address" });
  const submit = async (text: string) => {
    fireEvent.change(field, { target: { value: text } });
    await press(form.getByRole("button", { name: "Link" }));
  };
  await submit("#120");
  expect(await form.findByText("Linked #120.")).toBeTruthy();
  expect(field.value).toBe("");
  expect(row(120)).toBeTruthy();
  await submit("github.com/other/tools/issues/7");
  expect(await form.findByText("Linked #7.")).toBeTruthy();
  expect(row(7).textContent).toContain("other/tools");
  await submit("https://example.com/");
  expect(
    await form.findByText("This is not the address of a pull request or an issue."),
  ).toBeTruthy();
  expect(field.value).toBe("https://example.com/");
  await submit("0");
  expect(await form.findByText("Write a number or an address.")).toBeTruthy();
});

test("Open in Forge shows the item in the project's Forge", async () => {
  await start();
  await screen.findByRole("list", { name: /^Pull requests/ });
  await choose(97, "Open in Forge");
  expect(currentView(getHistory())).toEqual({
    kind: "forge",
    machine: "local",
    project: "p1",
    tab: "pullRequests",
    item: "97",
    repository: "sample/whaleshark",
  });
});

test("a link that could not be read says so in its row while the others stay", async () => {
  const app = startGit();
  app.sessions.setLinks("s1", sampleLinks(Date.now()));
  const { links } = app.sessions;
  app.sessions.links = async (method, params) => {
    const outcome = await links(method, params);
    if (method !== "links.refresh" || !outcome.ok) return outcome;
    const { repository } = sampleLinks(0).pulls[0]!;
    const problem = { kind: "pullRequest", repository, number: 97, code: "x", message: "Gone." };
    return { ok: true, value: { ...outcome.value, problems: [problem] } } as typeof outcome;
  };
  act(() => updateLayout((state) => withTools(state, false)));
  await openSession("s1");
  await showPullRequestTab();
  await waitFor(() => expect(row(97).textContent).toContain("Could not refresh: Gone."));
  expect(row(100).textContent).not.toContain("Could not refresh");
});

test("the pull requests an agent opened in a turn are a card in the conversation, which opens one in the side panel", async () => {
  const app = await start();
  await screen.findByRole("list", { name: "Pull requests, 4" });
  await press(row(97));
  const { pulls } = sampleLinks(Date.now());
  await act(async () =>
    app.sessions.write("s1", {
      id: "opened",
      kind: "tool",
      tool: {
        kind: "command",
        command: "gh pr create --fill",
        output: pulls.map(({ url }) => url).join("\n"),
        exitCode: 0,
      },
      status: "done",
      duration: 100,
      time: Date.now(),
    }),
  );
  const opened = await screen.findByRole("list", { name: "Pull requests opened" });
  const named = within(opened)
    .getAllByRole("button")
    .map((button) => button.ariaLabel);
  expect(named).toEqual([
    "#100 Reconnect the tunnel, Checks running",
    "#102 Show the tunnel's state in the status bar, Checks failed",
    "#97 Keep the SSH key prompt on top, Ready to merge",
    "#91 Log why a tunnel closed, Merged",
  ]);
  await press(within(opened).getByRole("button", { name: /^#102 / }));
  expect(await screen.findByText("tunnel-102 → tunnel-100")).toBeTruthy();
  expect(back()).toBeTruthy();
});
