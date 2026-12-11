import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import type { Agent } from "../sessions/data";
import { createMockSource, sampleAgents, type MockOptions } from "../sessions/mock";
import { ok, type Outcome } from "../sessions/project-actions";
import type { Session } from "../sessions/model";
import { renderApp } from "../test/app";
import { approvalRequest } from "../test/requests";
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

const picker = () => screen.getByRole("combobox", { name: "Permission mode" });
const queryPicker = () => screen.queryByRole("combobox", { name: "Permission mode" });
const listedPicker = () => screen.findByRole("combobox", { name: "Permission mode" });
const optionNames = () => screen.getAllByRole("option").map((option) => option.textContent);

describe("the session's mode picker", () => {
  test("shows the session's mode, below the composer, and lists the modes its agent offers in ladder order", async () => {
    const { user } = start([session("a", { mode: "accept-edits", agent: "sample-careful" })]);
    await open();
    const shown = await listedPicker();
    expect(shown.textContent).toContain("Accept edits");
    const composer = screen.getByRole("textbox", { name: "Message" });
    expect(composer.compareDocumentPosition(shown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(shown);
    await screen.findByRole("listbox");
    expect(optionNames()).toEqual([
      "Ask for everythingWhaleshark enforces this mode.",
      "Accept editsThe agent enforces this mode.",
      "Full accessWhaleshark enforces this mode.",
    ]);
  });

  test("keeps a mode its agent no longer offers as the current choice, and lists the others", async () => {
    const { user } = start([session("a", { mode: "auto", agent: "sample-careful" })]);
    await open();
    const shown = await listedPicker();
    expect(shown.textContent).toContain("Auto");
    await user.click(shown);
    await screen.findByRole("listbox");
    expect(
      optionNames().map((name) => name?.replace(/(Whaleshark|The agent) enforces this mode\./, "")),
    ).toEqual(["Ask for everything", "Accept edits", "Auto", "Full access"]);
    expect(screen.getByRole("option", { name: "Auto" }).getAttribute("aria-disabled")).toBe("true");
  });

  test("shows a mode the app does not know by its id, and offers it nowhere else", async () => {
    start([session("a", { mode: "plan" })]);
    await open();
    expect((await listedPicker()).textContent).toContain("plan");
  });

  test("is absent when the session has no mode, or its agent offers none", async () => {
    start(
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
      expect(queryPicker()).toBeNull();
    }
  });

  test("switches with the source, busy while it runs, showing the mode the source reports", async () => {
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
    await user.click(await listedPicker());
    await user.click(await screen.findByRole("option", { name: /^Full access/ }));
    expect(spy).toHaveBeenCalledWith("a", "full-access");
    expect(picker().textContent).toContain("Ask for everything");
    expect(picker().getAttribute("aria-busy")).toBe("true");
    expect(picker().hasAttribute("data-disabled")).toBe(true);
    expect(picker().querySelector("[data-spinner]")).not.toBeNull();
    await act(async () => release());
    await waitFor(() => expect(picker().textContent).toContain("Full access"));
    expect(picker().getAttribute("aria-busy")).toBeNull();
    expect(picker().querySelector("[data-spinner]")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(picker()));
  });

  test("a failed switch shows on the composer's failure line, keeps the mode, and lists the agents again", async () => {
    const { user, source } = start([session("a", { mode: "ask", agent: "sample-careful" })]);
    vi.spyOn(source, "setMode").mockResolvedValue({
      ok: false,
      failure: { message: "The agent does not offer this mode now.", code: "mode_unavailable" },
    });
    const list = vi.spyOn(source, "listAgents");
    await open();
    await user.click(await listedPicker());
    const before = list.mock.calls.length;
    await user.click(await screen.findByRole("option", { name: /^Full access/ }));
    expect(
      (await screen.findByText("The agent does not offer this mode now.")).closest("[aria-live]"),
    ).not.toBeNull();
    expect(picker().textContent).toContain("Ask for everything");
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(before));
    expect(picker().getAttribute("aria-busy")).toBeNull();
  });

  test("keeps its choices while the agents are read again", async () => {
    const { source } = start([session("a", { mode: "ask", agent: "sample-careful" })]);
    await open();
    await listedPicker();
    let finish: (outcome: Outcome<readonly Agent[]>) => void = () => {};
    vi.spyOn(source, "listAgents").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    act(() =>
      source.put({
        sessions: [session("a", { mode: "ask", agent: "sample-careful", title: "Renamed" })],
      }),
    );
    expect(queryPicker()).not.toBeNull();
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
      await user.click(await listedPicker());
      await user.click(await screen.findByRole("option", { name: /^Accept edits/ }));
      await waitFor(() => expect(setMode).toHaveBeenCalledWith(id, "accept-edits"));
      await waitFor(() => expect(picker().textContent).toContain("Accept edits"));
    }
  });
});
