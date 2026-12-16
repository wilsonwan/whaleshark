import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import type { Agent } from "../sessions/data";
import { createMockSource, sampleAgents, type MockOptions } from "../sessions/mock";
import { ok, type Outcome } from "../sessions/project-actions";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { approvalRequest } from "../test/requests";
import {
  chooseMode,
  closePicker,
  modeButton,
  openModes,
  openPicker,
  picker,
} from "../test/composer-picker";
import { needing, openItem, project, session } from "../test/sessions";

const quiet: MockOptions = { agent: { reply: () => [], followUp: () => [] } };
const careful = sampleAgents.find((agent) => agent.id === "sample-careful")!;
const bare: Agent = { ...careful, id: "bare", modes: null };

function start(sessions: Session[], agents: readonly Agent[] = sampleAgents, timelines = {}) {
  const source = createMockSource(
    { projects: [project("p1")], sessions, timelines },
    { ...quiet, agents },
  );
  return { ...renderApp({ source }), source };
}

async function open(id = "a") {
  await act(async () => {
    showView({ kind: "session", id });
    await Promise.resolve();
  });
}

async function shownMode(user: ReturnType<typeof start>["user"]) {
  return (await (await openPicker(user)).findByRole("button", { name: "Permission mode" })).title;
}

describe("the session's mode picker", () => {
  test("shows the session's mode and lists the modes its agent offers in ladder order", async () => {
    const { user } = start([session("a", { mode: "accept-edits", agent: "sample-careful" })]);
    await open();
    expect(await shownMode(user)).toBe("Accept edits");
    const modes = await openModes(user);
    expect(modes.map((mode) => mode.textContent)).toEqual([
      "Ask for everythingWhaleshark enforces this mode.",
      "Accept editsThe agent enforces this mode.",
      "Full accessWhaleshark enforces this mode.",
    ]);
    expect(modes.map((mode) => mode.getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
      "false",
    ]);
  });

  test("shows a mode its agent no longer offers, and lists only those it does", async () => {
    const { user } = start([session("a", { mode: "auto", agent: "sample-careful" })]);
    await open();
    expect(await shownMode(user)).toBe("Auto");
    const modes = await openModes(user);
    expect(
      modes.map((mode) =>
        mode.textContent.replace(/(Whaleshark|The agent) enforces this mode\./, ""),
      ),
    ).toEqual(["Ask for everything", "Accept edits", "Full access"]);
    expect(modes.filter((mode) => mode.getAttribute("aria-pressed") === "true")).toEqual([]);
  });

  test("shows a mode the app does not know by its id, and offers it nowhere else", async () => {
    const { user } = start([session("a", { mode: "plan" })]);
    await open();
    expect(await shownMode(user)).toBe("plan");
    expect((await openModes(user)).map((mode) => mode.textContent).join()).not.toContain("plan");
  });

  test("is absent when the session has no mode, or its agent offers none", async () => {
    const { user } = start(
      [
        session("a", { mode: null }),
        session("b", { mode: "ask", agent: "bare" }),
        session("c", { mode: "ask", agent: "gone" }),
      ],
      [...sampleAgents, bare],
    );
    for (const id of ["a", "b", "c"]) {
      await open(id);
      await screen.findByRole("textbox", { name: "Message" });
      await act(async () => {});
      await openPicker(user);
      expect(modeButton()).toBeNull();
      await closePicker(user);
    }
  });

  test("switches with the source, disabled while it runs, showing the mode the source reports", async () => {
    const { user, source } = start([session("a", { mode: "ask", agent: "sample-careful" })]);
    const real = source.setMode.bind(source);
    let release = () => {};
    const spy = vi.spyOn(source, "setMode").mockImplementation(
      (id, mode) =>
        new Promise<Outcome<void>>((resolve) => {
          release = () => void real(id, mode).then(resolve);
        }),
    );
    await open();
    await chooseMode(user, "Full access");
    expect(spy).toHaveBeenCalledWith("a", "full-access");
    expect(modeButton()!.title).toBe("Ask for everything");
    expect(picker().disabled).toBe(true);
    for (const mode of await openModes(user)) expect(mode.disabled).toBe(true);
    await user.keyboard("{Escape}");
    await act(async () => release());
    await waitFor(() => expect(modeButton()!.title).toBe("Full access"));
    expect(picker().disabled).toBe(false);
    await waitFor(() => expect(document.activeElement).toBe(modeButton()));
  });

  test("a choice made while the connection was replaced since the last render still reaches the source", async () => {
    const { user, source } = start([
      session("a", { mode: "full-access", agent: "sample-careful" }),
    ]);
    const setMode = vi.spyOn(source, "setMode");
    await open();
    const modes = await openModes(user);
    const replaced = { ...source.getConnection() };
    source.getConnection = () => replaced;
    await user.click(modes.find((mode) => mode.textContent.startsWith("Ask for everything"))!);
    await waitFor(() => expect(setMode).toHaveBeenCalledWith("a", "ask"));
  });

  test("a failed switch shows on the composer's failure line, keeps the mode, and lists the agents again", async () => {
    const { user, source } = start([session("a", { mode: "ask", agent: "sample-careful" })]);
    vi.spyOn(source, "setMode").mockResolvedValue({
      ok: false,
      failure: { message: "The agent does not offer this mode now.", code: "mode_unavailable" },
    });
    const list = vi.spyOn(source, "listAgents");
    await open();
    await openModes(user);
    const before = list.mock.calls.length;
    await user.click(screen.getByRole("button", { name: /^Full access/ }));
    expect(
      (await screen.findByText("The agent does not offer this mode now.")).closest("[aria-live]"),
    ).not.toBeNull();
    expect(modeButton()!.title).toBe("Ask for everything");
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
    expect(picker().disabled).toBe(false);
  });

  test("keeps its choices while the agents are read again", async () => {
    const { user, source } = start([session("a", { mode: "ask", agent: "sample-careful" })]);
    await open();
    expect(await shownMode(user)).toBe("Ask for everything");
    let finish: (outcome: Outcome<readonly Agent[]>) => void = () => {};
    vi.spyOn(source, "listAgents").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    act(() =>
      source.put({
        sessions: [session("a", { mode: "ask", agent: "sample-careful", title: "Renamed" })],
      }),
    );
    expect(await openModes(user)).toHaveLength(3);
    finish(ok(sampleAgents));
  });

  test("works while the agent works and while it needs the user", async () => {
    const request = approvalRequest("r1");
    const { user, source } = start(
      [
        session("a", { mode: "ask", state: "working" }),
        needing("b", "approval", undefined, { mode: "ask" }, request),
      ],
      sampleAgents,
      { b: [openItem(request)] },
    );
    const setMode = vi.spyOn(source, "setMode");
    for (const id of ["a", "b"]) {
      await open(id);
      await chooseMode(user, "Accept edits");
      await waitFor(() => expect(setMode).toHaveBeenCalledWith(id, "accept-edits"));
      await waitFor(() => expect(modeButton()!.title).toBe("Accept edits"));
      await closePicker(user);
    }
  });
});
