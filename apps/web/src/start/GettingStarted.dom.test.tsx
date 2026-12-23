import { act, screen, waitFor, within } from "@testing-library/react";
import type { Entity } from "@whaleshark/protocol";
import { beforeEach, expect, test } from "vite-plus/test";
import { guideLink } from "../help";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { createServerSource } from "../sessions/server-source";
import { renderApp } from "../test/app";
import {
  agent,
  connectedState,
  fakeServer,
  flush,
  liveSource,
  onLocal,
  result,
} from "../test/server";
import { gettingStartedDone } from "./progress";

beforeEach(() => localStorage.clear());

const projectEntity = (id: string, name: string, seq = 2): Entity =>
  ({ kind: "project", id, seq, data: { name, path: `/code/${id}` } }) as Entity;
const page = () => screen.findByRole("heading", { name: "Getting started" });
const section = (name: string) => screen.getByRole("region", { name });
const step = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`^\\d?${name}`) }).getAttribute("aria-expanded");

async function answerAgents(fake: ReturnType<typeof fakeServer>, ready = true) {
  await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
  fake.replyTo(
    "agents.list",
    result({ agents: [{ ...agent("fake", "Fake agent"), state: ready ? "ready" : "missing" }] }),
  );
  await flush();
}

test("a fresh profile opens on Getting started with the server step done, the ready agents named with and, Start disabled, and Set up later finishes it until Help opens it again", async () => {
  const { fake, source } = await liveSource();
  const { user } = renderApp({ source, fresh: true });
  await page();
  await waitFor(() => expect(fake.waiting()).toContain("agents.list"));
  fake.replyTo(
    "agents.list",
    result({
      agents: [
        { ...agent("fake", "Fake agent"), state: "ready" },
        { ...agent("other", "Other agent, no auto mode"), state: "ready" },
      ],
    }),
  );
  await flush();
  expect(within(section("This computer")).getByText(/Whaleshark is running/)).toBeTruthy();
  expect(
    within(section("Agents")).getByText("Fake agent and Other agent, no auto mode ready"),
  ).toBeTruthy();
  expect(step("Agents")).toBe("false");
  expect(step("First project")).toBe("true");
  expect(screen.getByRole("button", { name: "Start" }).hasAttribute("disabled")).toBe(true);
  expect(
    within(section("First project")).getByRole("button", { name: "Open a folder" }),
  ).toBeTruthy();
  expect(
    within(section("First project")).getByRole("button", { name: "Clone by URL" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "Read the guide" }).getAttribute("href")).toBe(
    guideLink("docs/get-started.md"),
  );
  expect(gettingStartedDone()).toBe(false);
  await user.click(screen.getByRole("button", { name: "Set up later" }));
  expect(gettingStartedDone()).toBe(true);
  expect(screen.queryByRole("heading", { name: "Getting started" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Help" }));
  await user.click(await screen.findByRole("menuitem", { name: "Getting started" }));
  await page();
  expect(within(section("This computer")).getByText("Done")).toBeTruthy();
});

test("someone who already has a project never sees it, and it is marked finished", async () => {
  const { source } = await liveSource({ entities: [projectEntity("p1", "alpha")] });
  renderApp({ source, fresh: true });
  await act(async () => {});
  expect(screen.queryByRole("heading", { name: "Getting started" })).toBeNull();
  expect(gettingStartedDone()).toBe(true);
});

test("a server that is not installed opens it on the step that needs attention", async () => {
  const fake = fakeServer({
    ...connectedState(1),
    state: "not-installed",
    reason: "missing",
  } as never);
  renderApp({ source: createServerSource(fake.server), fresh: true });
  await page();
  expect(step("This computer")).toBe("true");
  expect(within(section("This computer")).getByRole("region", { name: "Connection" })).toBeTruthy();
});

test("a server that does not run opens it on a fresh profile, with the server as the first step", async () => {
  const fake = fakeServer({
    ...connectedState(1),
    state: "not-running",
    connectedBefore: false,
  } as never);
  renderApp({ source: createServerSource(fake.server), fresh: true });
  await page();
  expect(step("This computer")).toBe("true");
  expect(section("This computer").textContent).toContain("No Whaleshark server is running");
});

test("a server that was just installed is starting in the first step", async () => {
  const fake = fakeServer({
    ...connectedState(1),
    state: "not-running",
    connectedBefore: false,
  } as never);
  const { user } = renderApp({ source: createServerSource(fake.server), fresh: true });
  await page();
  act(() => fake.setState({ state: "connecting", starting: true, ...onLocal }));
  const area = section("This computer");
  expect(within(area).getByText("The server on this computer is starting.")).toBeTruthy();
  expect(area.textContent).not.toContain("No Whaleshark server is running");
  await user.click(within(area).getByRole("button", { name: /This computer/ }));
  expect(within(area).getByText("The server is starting")).toBeTruthy();
  expect(area.textContent).not.toContain("Needs attention");
});

test("once every step is done, Start opens the new session screen with the project and the other button closes", async () => {
  const { fake, source } = await liveSource();
  const { user } = renderApp({ source, fresh: true });
  await page();
  await answerAgents(fake);
  act(() => fake.changed(1, "e1", 1, 2, [projectEntity("p1", "alpha")]));
  const start = screen.getByRole("button", { name: "Start" });
  await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
  expect(
    within(section("First project")).queryByText("alpha") ?? screen.getByText("alpha"),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Set up later" })).toBeNull();
  expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  await user.click(start);
  expect(gettingStartedDone()).toBe(true);
  expect(await screen.findByRole("combobox", { name: "Project" })).toBeTruthy();
});

test("the new session screen shows the connection notice when the server is not running", async () => {
  const fake = fakeServer({
    ...connectedState(1),
    state: "not-running",
    connectedBefore: false,
  } as never);
  renderApp({ source: createServerSource(fake.server) });
  await act(async () => {});
  const field = await screen.findByRole("textbox", { name: "Message" });
  const notice = screen.getByRole("region", { name: "Connection" });
  expect(notice.textContent).toContain("No Whaleshark server is running");
  expect(notice.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("adding a project from Getting started comes back to it with the step done", async () => {
  const source = createMockSource({ projects: [], sessions: [] });
  const { user } = renderApp({ source, fresh: true });
  await act(async () => showView({ kind: "start" }));
  await page();
  await user.click(within(section("First project")).getByRole("button", { name: "Open a folder" }));
  const dialog = await screen.findByRole("dialog", { name: "Add project" });
  const field = within(dialog).getByLabelText<HTMLInputElement>("Folder");
  await user.clear(field);
  await user.type(field, "/home/user");
  await user.click(within(dialog).getByRole("button", { name: "Add project" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(screen.getByRole("heading", { name: "Getting started" })).toBeTruthy();
  expect(within(section("First project")).getByText("Done")).toBeTruthy();
});
