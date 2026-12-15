import { act, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { openSettings } from "../shell/overlays";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project, session } from "../test/sessions";

const picture = "data:image/png;base64,AAAA";

function start() {
  return renderApp({
    source: createMockSource(
      {
        projects: [project("p1", "lantern"), project("p2", "orchard")],
        sessions: [session("s1", { title: "Trim the wick", project: "p1" })],
      },
      { projectIcons: { p1: picture } },
    ),
  });
}

function iconIn(element: Element) {
  const icon = element.querySelector("[data-project-icon]");
  return icon?.getAttribute("src") ?? icon?.getAttribute("data-letter");
}

test("the row and the title of the open session show the project's icon", async () => {
  const { user } = start();
  const row = screen.getByRole("button", { name: /^Trim the wick,/ });
  expect(iconIn(row)).toBe(picture);
  await user.click(row);
  const main = screen.getByRole("main");
  expect(iconIn(main)).toBe(picture);
});

test("the project picker of a new session shows each project's icon, chosen or listed", async () => {
  const { user } = start();
  const picker = await screen.findByRole("combobox", { name: "Project" });
  expect(iconIn(picker)).toBe(picture);
  await user.click(picker);
  const options = await screen.findAllByRole("option");
  expect(options.map(iconIn)).toEqual([picture, "O"]);
  await user.click(options[1]!);
  expect(iconIn(picker)).toBe("O");
});

test("the projects page shows each project's icon", async () => {
  start();
  act(() => openSettings("projects"));
  const page = await screen.findByRole("dialog", { name: "Projects" });
  const rows = [...page.querySelectorAll("[data-project-id]")];
  expect(rows.map(iconIn)).toEqual([picture, "O"]);
  expect(within(page).getByText("orchard")).toBeTruthy();
});
