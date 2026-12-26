import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { type Agent, ok, type Outcome, type Session } from "../sessions";
import { createMockSource, sampleAgents, type MockOptions } from "../sessions/mock";
import { renderApp } from "../test/app";
import { approvalRequest } from "../test/requests";
import {
  chooseMode,
  closePicker,
  isRefused,
  openModes,
  openPicker,
  picker,
  shownMode,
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

async function modeIn(user: ReturnType<typeof start>["user"]) {
  await user.click(await screen.findByRole("button", { name: /^Permissions, / }));
  await screen.findByRole("dialog", { name: "Permissions" });
  return shownMode();
}

test("history shortcuts leave focus on the new session's permission mode", async () => {
  const { user } = start([], [careful]);
  const [ask, edits] = await openModes(user);
  ask!.focus();
  await user.keyboard("{Alt>}{ArrowRight}{/Alt}");
  expect(document.activeElement).toBe(ask);
  await user.keyboard("{ArrowRight}");
  expect(document.activeElement).toBe(edits);
  await user.keyboard("{Alt>}{ArrowLeft}{/Alt}");
  expect(document.activeElement).toBe(edits);
  await user.keyboard("{ArrowLeft}");
  expect(document.activeElement).toBe(ask);
});

describe("the session's mode picker", () => {
  test("shows the session's mode, lists its agent's modes in ladder order, and shows a mode it no longer offers or the app does not know", async () => {
    const { user } = start([
      session("a", { mode: "accept-edits", agent: "sample-careful" }),
      session("b", { mode: "auto", agent: "sample-careful" }),
      session("c", { mode: "plan" }),
    ]);
    await open();
    expect(await modeIn(user)).toBe("Accept edits");
    const modes = await openModes(user);
    expect(modes.map((mode) => mode.ariaLabel)).toEqual([
      "Ask for everything: asks before edits and before commands that do more than read",
      "Accept edits: edits in the session's folder go through, most else asks first",
      "Full access: the agent acts without asking first",
    ]);
    modes[0]!.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(modes[1]);
    await user.keyboard("{ArrowLeft}");
    expect(document.activeElement).toBe(modes[0]);
    const byApp = "Whaleshark enforces this mode, not the agent.";
    expect(modes.map((mode) => mode.getAttribute("aria-description"))).toEqual([
      byApp,
      null,
      byApp,
    ]);
    expect(modes.map((mode) => mode.getAttribute("aria-pressed"))).toEqual([
      "false",
      "true",
      "false",
    ]);
    await closePicker(user);

    await open("b");
    expect(await modeIn(user)).toBe("Auto");
    const offered = await openModes(user);
    expect(offered.map((mode) => mode.ariaLabel!.split(":")[0])).toEqual([
      "Ask for everything",
      "Accept edits",
      "Full access",
    ]);
    expect(offered.filter((mode) => mode.getAttribute("aria-pressed") === "true")).toEqual([]);
    await closePicker(user);

    await open("c");
    expect(await modeIn(user)).toBe("plan");
    expect((await openModes(user)).map((mode) => mode.ariaLabel).join()).not.toContain("plan");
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
      expect(shownMode()).toBeNull();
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
    expect(screen.getByText("Changing to Full access…")).toBeTruthy();
    expect(shownMode()).toBe("Ask for everything");
    expect(picker().disabled).toBe(true);
    const [careful, , free] = await openModes(user);
    expect(careful!.getAttribute("aria-pressed")).toBe("true");
    for (const mode of await openModes(user)) expect(isRefused(mode)).toBe(true);
    await user.click(careful!);
    expect(spy).toHaveBeenCalledOnce();
    await user.click(free!);
    await act(async () => release());
    await waitFor(() => expect(shownMode()).toBe("Full access"));
    expect(picker().disabled).toBe(false);
    expect(document.activeElement).toBe(free);
    const trigger = screen.getByRole("button", { name: "Permissions, Full access" });
    expect(trigger.textContent).toBe("Full access");
    expect(trigger.querySelector("svg")).toBeTruthy();
    expect(trigger.querySelector("[data-permission-mode]")?.className).not.toContain("hidden");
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
    expect(shownMode()).toBe("Ask for everything");
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
    expect(picker().disabled).toBe(false);
  });

  test("keeps its choices while the agents are read again", async () => {
    const { user, source } = start([session("a", { mode: "ask", agent: "sample-careful" })]);
    await open();
    expect(await modeIn(user)).toBe("Ask for everything");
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

  test("an agent with one mode has its name and no choice", async () => {
    const single: Agent = { ...careful, id: "single", modes: [careful.modes![0]!] };
    const { user } = start([session("a", { mode: "ask", agent: "single" })], [single]);
    await open();
    expect(await modeIn(user)).toBe("Ask for everything");
    expect(screen.queryByRole("group", { name: "Permission mode" })).toBeNull();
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
      await waitFor(() => expect(shownMode()).toBe("Accept edits"));
      await closePicker(user);
    }
  });
});
