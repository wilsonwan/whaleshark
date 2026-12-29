import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { SourceProvider, type SessionSource } from "../sessions";
import { currentView, getHistory, renderApp, showView } from "../test/app";
import { useFastClock } from "../test/fast-clock";
import { projectsSource } from "../test/missions";
import { minute, session } from "../test/sessions";
import { ProjectLink, ProjectLinks } from "./ProjectLink";

beforeEach(useFastClock);

const idOf = (name: string) => name.padEnd(22, "_");
const linkTo = (name: string) => `whaleshark://project/${idOf(name)}`;
const view = () => currentView(getHistory());
const away = "(This project is not on a computer that this app reaches now)";
const conversation = () => within(document.querySelector<HTMLElement>("[data-conversation]")!);
const button = (name: string) => conversation().getByRole("button", { name });

const shops = () =>
  projectsSource([
    { name: "Shop", title: "The new shop", color: "teal" },
    { name: "Old", title: "Old shop", archived: Date.now() - minute },
  ]);

function open(source = shops()) {
  source.put({ sessions: [session("plain", { title: "Paint the walls" })] });
  const app = renderApp({ source });
  act(() => showView({ kind: "session", id: "plain" }));
  const openApp = vi.spyOn(window, "open");
  return { ...app, source, openApp };
}

type Source = ReturnType<typeof shops>;

const say = async (source: Source, text: string, item: object = {}) => {
  act(() => {
    source.write("plain", {
      kind: "agent",
      id: text,
      time: Date.now(),
      text,
      streaming: false,
      ...item,
    } as Parameters<Source["write"]>[1]);
  });
  await waitFor(() => expect(document.querySelector("[data-conversation] article")).not.toBeNull());
};

describe("a link to a project in a message", () => {
  test("is copied from the menu, sent, and opens the project", async () => {
    const { user } = open();
    const row = within(screen.getByRole("navigation", { name: "Projects" }));
    row.getByRole("button", { name: "The new shop" }).focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    const menu = await screen.findByRole("menu");
    await waitFor(() => expect(menu.contains(document.activeElement)).toBe(true));
    await user.keyboard("c");
    await screen.findByText("Copied");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await user.click(screen.getByRole("textbox", { name: "Message" }));
    await user.paste(`See ${await navigator.clipboard.readText()}.`);
    await user.click(screen.getByRole("button", { name: "Send" }));
    const link = await waitFor(() => button("The new shop"));
    expect(link.querySelector("svg")!.style.color).toBe("var(--look-teal)");
    expect(link.parentElement!.textContent).toBe("See The new shop.");
    link.focus();
    await user.keyboard("{Enter}");
    expect(view()).toEqual({ kind: "mission", machine: "local", id: idOf("Shop") });
  });

  test("keeps the words that somebody wrote, and follows the name of the project", async () => {
    const { user, source, openApp } = open();
    await say(
      source,
      `Read [the plan](${linkTo("Old")}/) and ${linkTo("Shop")}, in \`${linkTo("Old")}\``,
    );
    expect(button("the plan").title).toBe("Open the project “Old shop”");
    expect(conversation().queryByRole("link")).toBeNull();
    expect(conversation().getByText(linkTo("Old")).tagName).toBe("CODE");
    await act(() =>
      source.missions!.call("missions.update", { id: idOf("Shop"), title: "The big shop" }),
    );
    expect(button("The big shop")).toBeTruthy();
    await user.click(button("the plan"));
    expect(view()).toMatchObject({ kind: "mission", id: idOf("Old") });
    expect(openApp).not.toHaveBeenCalled();
  });

  test("works in what another session sent, which is no Markdown", async () => {
    const { source, user } = open();
    await say(source, `**Go** on in ${linkTo("Shop")}`, {
      kind: "user",
      from: { session: "Old" },
    });
    expect(conversation().getByText(/\*\*Go\*\* on in/)).toBeTruthy();
    await user.click(button("The new shop"));
    expect(view()).toMatchObject({ kind: "mission", id: idOf("Shop") });
  });

  test("to a project that no computer has says so beside it, and opens nothing", async () => {
    const { user, source } = open();
    await say(source, `See ${linkTo("Gone")} or [this](${linkTo("Gone")})`);
    const before = view();
    await user.click(button(linkTo("Gone")));
    expect(conversation().getByRole("alert").textContent).toBe(away);
    await user.click(button("this"));
    expect(conversation().getAllByText(away)).toHaveLength(2);
    expect(view()).toBe(before);
  });

  test("finds the project on another computer than that of the conversation", async () => {
    const here = projectsSource([]);
    const there = projectsSource([{ name: "Shop", title: "The new shop" }]);
    const state = {
      ...here.getState()!,
      machines: [
        { ...here.getState()!.machines[0]!, id: "desk" },
        { ...here.getState()!.machines[0]!, id: "attic" },
      ],
    };
    const both: SessionSource = {
      ...here,
      getState: () => state,
      forMachine: (id) => (id === "attic" ? there : here),
    };
    render(
      <SourceProvider source={here}>
        <ProjectLinks source={both}>
          <ProjectLink id={idOf("Shop")} isBare>
            {linkTo("Shop")}
          </ProjectLink>
        </ProjectLinks>
      </SourceProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "The new shop" }));
    expect(view()).toMatchObject({ kind: "mission", machine: "attic", id: idOf("Shop") });
  });
});

describe("a link to a project in the search", () => {
  const search = async (user: ReturnType<typeof open>["user"], text: string) => {
    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(document.activeElement!.getAttribute("role")).toBe("combobox"));
    await user.paste(text);
  };
  const options = () => screen.queryAllByRole("option");

  test.each(["Shop", "Old"])("finds that project alone, which Enter opens: %s", async (name) => {
    const { user, source } = open();
    await say(source, linkTo(name));
    const archive = vi.spyOn(source, "searchArchived");
    await search(user, ` ${linkTo(name)}\n`);
    expect(options()).toHaveLength(1);
    expect(options()[0]!.textContent).toContain(name === "Shop" ? "The new shop" : "Old shop");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(view()).toMatchObject({ kind: "mission", id: idOf(name) });
    expect(archive).not.toHaveBeenCalled();
  });

  test("to a project that is nowhere finds nothing, in the usual words", async () => {
    const { user } = open();
    await search(user, linkTo("Gone"));
    expect(options()).toHaveLength(0);
    expect(screen.getByText(`No matches for “${linkTo("Gone")}”`)).toBeTruthy();
  });
});
