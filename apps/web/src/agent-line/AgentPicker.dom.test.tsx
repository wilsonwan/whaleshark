import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import { commandById } from "../commands/registry";
import { listAgents } from "../new-session/agents";
import type { Agent } from "../sessions/data";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import {
  agentWith,
  allCapabilities,
  deferred,
  openSession,
  sampleModels,
  startApp,
} from "../test/agents";
import { needing, session, T0 } from "../test/sessions";

const first = { ...agentWith("quill", allCapabilities), name: "Quill" };
const second = {
  ...agentWith("opal", allCapabilities),
  name: "Opal",
  modes: first.modes!.filter((m) => m.mode !== "auto"),
};
const row = (fields: Parameters<typeof session>[1] = {}) =>
  session("a", { agent: first.id, mode: "auto", ...fields });
const picker = () => screen.getByRole("combobox", { name: "Agent" });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const command = commandById("session.switchAgent");
const start = (agents: Agent[] = [first, second]) =>
  startApp({ sessions: [row(), session("b")], agents });
type User = ReturnType<typeof start>["user"];
async function choose(user: User) {
  await user.click(picker());
  await user.click(await screen.findByRole("option", { name: "Opal" }));
  const dialog = await screen.findByRole("dialog", { name: "Switch to Opal?" });
  await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
  return dialog;
}
const closed = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

test("lists arbitrary agents in order, marks hidden text, clips names and details and distinguishes displayed duplicates", async () => {
  const long = "a".repeat(79);
  const { user, source } = start([
    { ...second, name: long + "🐋x" },
    first,
    {
      ...agentWith("off", {}),
      name: long + "🐋y",
      state: "missing",
      message: "\u202e" + "x".repeat(300),
    },
    { ...agentWith("other", {}), name: "Other\u200b", state: "unknown", message: null },
    { ...agentWith("more", {}), name: "Quill", state: "signed-out", message: "Sign in" },
  ]);
  source.listAgents.mockClear();
  await openSession();

  expect(source.listAgents).toHaveBeenCalledOnce();
  expect(picker().textContent).toBe("Quill (quill)");
  expect(screen.getAllByRole("combobox")[0]).toBe(picker());
  await user.click(picker());
  const options = await screen.findAllByRole("option");
  expect(options.map((o) => o.textContent)).toEqual([
    long + "… (opal)",
    "Quill (quill)",
    long + "… (off)\u202e" + "x".repeat(299) + "…",
    "Other\u200bAgent unavailable",
    "Quill (more)Sign in",
  ]);
  for (const option of options.slice(2)) expect(option.getAttribute("aria-disabled")).toBe("true");
  expect(document.querySelectorAll("[data-hidden-character]")).toHaveLength(2);
  await user.click(options[1]!);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(source.switchAgent).not.toHaveBeenCalled();
});

test("keeps one agent selectable, uses its known name while loading and id on failure or removal", async () => {
  const { source, user } = start([first]);
  await openSession();
  expect(picker().textContent).toBe("Quill");
  await user.click(picker());
  expect(await screen.findAllByRole("option")).toHaveLength(1);
  await user.keyboard("{Escape}");
  const load = deferred<Outcome<Agent[]>>();
  source.listAgents.mockReturnValueOnce(load.promise);
  act(() => listAgents(source));
  expect(picker().textContent).toBe("Quill");
  expect(picker().hasAttribute("data-disabled")).toBe(true);
  expect(command.available()).toBe(false);
  await act(async () => load.resolve(failed("no list")));
  expect(picker().textContent).toBe(first.id);
  expect(description()).toBe("Could not list the agents.");
  expect(command.available()).toBe(false);
  source.listAgents.mockResolvedValueOnce(ok([second]));
  await act(async () => listAgents(source));
  expect(picker().textContent).toBe(first.id);
  await choose(user);
});

function description() {
  return document.getElementById(picker().getAttribute("aria-describedby")!)?.textContent;
}

test("the picker and command follow directory restrictions even if the queue read fails", async () => {
  const { source } = start();
  expect(command.available()).toBe(false);
  source.queue.mockResolvedValue(failed("Queue unavailable"));
  await openSession();
  const hold = { reason: "building", until: Date.now() + 60000 };
  const queue = { count: 1, version: 4 };
  for (const [entry, message] of [
    [needing("a", "approval", T0, { hold, queue }), "Answer the open request before switching"],
    [
      row({ state: "working", hold, queue }),
      "An agent holds this session working. Stop it before switching",
    ],
    [
      row({ state: "working", queue }),
      "Wait for the agent to finish, or stop it, before switching",
    ],
    [row({ queue }), "Send or remove the queued messages before switching"],
    [row({ worktree: { state: "missing", branch: "main" } }), "The worktree is missing."],
    [row({ worktree: { state: "removed", branch: "main" } }), "The worktree was removed."],
  ] as const) {
    await act(async () => source.put({ sessions: [entry] }));
    expect(description()).toBe(message);
    expect(picker().hasAttribute("data-disabled")).toBe(true);
    expect(command.available()).toBe(false);
  }
  expect(source.queue).toHaveBeenCalledWith("a");
  act(() =>
    source.put({
      sessions: [row({ archivedAt: T0, worktree: { state: "ready", branch: "main" } })],
    }),
  );
  expect(command.available()).toBe(true);
  expect(picker().hasAttribute("data-disabled")).toBe(false);
  const connection = source.getConnection();
  if (connection.source !== "server") throw Error();
  vi.spyOn(source, "getConnection").mockReturnValue({ ...connection, live: false });
  act(() => source.reconnect());
  expect(description()).toBe("This server is not connected.");
  expect(command.available()).toBe(false);
});

test("the palette opens the list for keyboard selection, Escape and Cancel return focus without a call", async () => {
  const { user, source } = start();
  await openSession();
  for (const cancel of ["list", "escape", "cancel"]) {
    await user.keyboard("{Control>}k{/Control}");
    const palette = await screen.findByRole("dialog", { name: "Command palette" });
    await user.click(within(palette).getByRole("option", { name: "Switch agent…" }));
    const option = await screen.findByRole("option", { name: "Opal" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(option.hasAttribute("data-highlighted")).toBe(true));
    if (cancel !== "list") {
      await user.keyboard("{Enter}");
      const dialog = await screen.findByRole("dialog", { name: "Switch to Opal?" });
      await waitFor(() => expect(document.activeElement).toBe(button("Cancel")));
      expect(dialog.textContent).toContain(
        "The next message will carry a written record of the conversation to Opal. The old conversation with Quill will not resume. The model and thinking level reset to Opal's defaults.",
      );
      expect(dialog.textContent).toContain("The expected mode is Accept edits.");
    }
    if (cancel === "cancel") await user.click(button("Cancel"));
    else await user.keyboard("{Escape}");
    await closed();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(picker()));
  }
  expect(source.switchAgent).not.toHaveBeenCalled();
});

test("submits once, blocks dismissal while pending, and shows a server refusal during a concurrent turn", async () => {
  const { source, user } = start();
  const pending = deferred<Outcome<void>>();
  source.switchAgent.mockReturnValue(pending.promise);
  await openSession();
  await choose(user);
  const submit = button("Switch");
  fireEvent.click(submit);
  fireEvent.click(submit);
  expect(submit.getAttribute("aria-busy")).toBe("true");
  expect(submit.disabled && button("Cancel").disabled).toBe(true);
  expect(command.available()).toBe(false);
  await user.keyboard("{Escape}");
  act(() => source.put({ sessions: [row({ state: "working" })] }));
  const message = "Busy\u202e" + "a".repeat(300);
  await act(async () => pending.resolve(failed(message, "session_busy")));
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toBe(message.slice(0, 300) + "…");
  expect(alert.querySelector("[data-hidden-character]")).toBeTruthy();
  expect(submit.disabled).toBe(true);
  await user.click(button("Cancel"));
  await closed();
  expect(description()).toContain("Wait for the agent");
  expect(source.switchAgent).toHaveBeenCalledExactlyOnceWith("a", "opal");
});

test("changes only through the directory and follows the new capabilities, modes, models and context", async () => {
  const { user, source } = startApp({
    sessions: [row({ model: "large", thinkingLevel: "high", context: { used: 50, limit: 100 } })],
    agents: [first, second],
    models: { quill: sampleModels, opal: [{ ...sampleModels[1]!, name: "Pearl" }] },
  });
  await openSession();
  expect(button("Context: 50% used")).toBeTruthy();
  const text = screen.getByLabelText<HTMLTextAreaElement>("Message");
  await user.type(text, "keep me");
  await choose(user);
  act(() => source.put({ sessions: [row({ model: "small" })] }));
  await user.click(button("Switch"));
  await closed();
  expect(source.switchAgent).toHaveBeenCalledExactlyOnceWith("a", "opal");
  expect(source.send).not.toHaveBeenCalled();
  expect(text.value).toBe("keep me");
  expect(picker().textContent).toBe("Opal");
  expect(screen.getByLabelText("Permission mode").textContent).toBe("Accept edits");
  expect(screen.getByLabelText("Model").textContent).toBe("Default (Pearl)");
  expect(screen.queryByLabelText("Thinking")).toBeNull();
  expect(button("Context: not known yet")).toBeTruthy();
  expect(await screen.findByRole("button", { name: "Show handover for Opal" })).toBeTruthy();
});

test("tracks the actual parent, offered modes, readiness and holds while confirming", async () => {
  const { user, source } = start();
  await openSession();
  const put = (fields: Parameters<typeof session>[1]) =>
    act(() => source.put({ sessions: [row(fields)] }));
  act(() => source.put({ sessions: [row({ startedBy: "b" }), session("b", { mode: "ask" })] }));
  const dialog = await choose(user);
  expect(dialog.textContent).toContain("The expected mode is Accept edits.");
  put({ parent: "b" });
  expect(dialog.textContent).toContain("The expected mode is Ask for everything.");
  put({ parent: "b", hold: { reason: "waiting", until: Date.now() + 60000 } });
  expect(button("Switch").disabled).toBe(true);
  put({ mode: "ask" });
  expect(dialog.textContent).not.toContain("expected mode");
  async function offer(patch: Partial<Agent>) {
    source.listAgents.mockResolvedValueOnce(ok([first, { ...second, ...patch }]));
    await act(async () => listAgents(source));
  }
  await offer({ modes: [{ mode: "full-access", enforcedBy: "agent" }] });
  expect(dialog.textContent).toContain(
    "Opal offers no mode with this session's permissions or fewer. Change the session's mode first.",
  );
  expect(button("Switch").disabled).toBe(true);
  put({ mode: "future" });
  expect(button("Switch").disabled).toBe(false);
  expect(dialog.textContent).not.toContain("expected mode");
  await offer({ modes: null });
  put({});
  expect(button("Switch").disabled).toBe(false);
  expect(dialog.textContent).not.toContain("expected mode");
  await offer({ state: "outdated", message: "Please update" });
  expect(button("Switch").disabled).toBe(true);
  expect(dialog.textContent).toContain("Please update");
  await offer({ name: "Renamed" });
  await closed();
  expect(source.switchAgent).not.toHaveBeenCalled();
});

test("discards a stale confirmation after an external switch but not a model change", async () => {
  const { source, user } = start();
  await openSession();
  await choose(user);
  act(() => source.put({ sessions: [row({ model: "changed", thinkingLevel: "high" })] }));
  expect(button("Switch").disabled).toBe(false);
  act(() => source.put({ sessions: [row({ agent: "opal" })] }));
  await closed();
  expect(picker().textContent).toBe("Opal");
  expect(source.switchAgent).not.toHaveBeenCalled();
});

test.each(["reconnect", "navigate"])("ignores a late result after %s", async (action) => {
  const { source, user } = start();
  const reply = deferred<Outcome<void>>();
  source.switchAgent.mockReturnValueOnce(reply.promise);
  await openSession();
  await choose(user);
  await user.click(button("Switch"));
  if (action === "reconnect") act(() => source.reconnect());
  else await openSession("b");
  await closed();
  if (action === "reconnect")
    expect(screen.getByRole("alert").textContent).toContain("may have switched");
  else expect(screen.queryByText(/may have switched/)).toBeNull();
  await act(async () => reply.resolve(failed("Late failure")));
  expect(screen.queryByText("Late failure")).toBeNull();
  expect(source.switchAgent).toHaveBeenCalledOnce();
});

test.each([
  [
    failed<void>("Unknown", "unknown_method"),
    "The server on this server cannot switch agents. Update the server.",
  ],
  [failed<void>("A subagent is running.", "session_busy"), "A subagent is running."],
  [failed<void>(appFailures.timeout), "may have switched"],
  [failed<void>(appFailures.connection_lost), "may have switched"],
  [failed<void>(appFailures.invalid), "may have switched"],
] as const)("reports a refusal or lost reply without retrying %j", async (result, message) => {
  const { source, user } = start();
  source.switchAgent.mockResolvedValueOnce(result);
  await openSession();
  await choose(user);
  await user.click(button("Switch"));
  expect(screen.getByRole("alert").textContent).toContain(message);
  await user.click(button("Cancel"));
  await closed();
  expect(source.switchAgent).toHaveBeenCalledOnce();
  expect(picker().textContent).toBe("Quill");
});

test("the picker follows an archived grandparent's mode and blocks a higher minimum", async () => {
  const { user, source } = startApp({
    agents: [first, second],
    sessions: [
      row({ parent: "p" }),
      session("p", { mode: "auto", parent: "g" }),
      session("g", { mode: "ask", archivedAt: T0 }),
    ],
  });
  await openSession();
  const dialog = await choose(user);
  expect(dialog.textContent).toContain("The expected mode is Ask for everything.");
  act(() => source.put({ sessions: [session("g", { mode: "future" })] }));
  expect(dialog.textContent).not.toContain("expected mode");
  expect(button("Switch").disabled).toBe(false);
  act(() => source.put({ sessions: [session("g", { mode: "ask" })] }));
  source.listAgents.mockResolvedValueOnce(
    ok([first, { ...second, modes: second.modes.filter((m) => m.mode !== "ask") }]),
  );
  await act(async () => listAgents(source));
  expect(button("Switch").disabled).toBe(true);
  act(() => source.put({ sessions: [session("g", { mode: "accept-edits" })] }));
  expect(button("Switch").disabled).toBe(false);
  expect(dialog.textContent).toContain("The expected mode is Accept edits.");
});

test.each([
  ["refusal", failed<void>("Already switched", "invalid_params"), "Already switched"],
  ["timeout", failed<void>(appFailures.timeout), "may have switched"],
] as const)(
  "keeps the %s notice when the directory switches first",
  async (_, outcome, message) => {
    const { source, user } = start();
    const pending = deferred<Outcome<void>>();
    source.switchAgent.mockReturnValueOnce(pending.promise);
    await openSession();
    await choose(user);
    await user.click(button("Switch"));
    act(() => source.put({ sessions: [row({ agent: second.id })] }));
    await act(async () => pending.resolve(outcome));
    await closed();
    expect(picker().textContent).toBe("Opal");
    expect(screen.getByRole("alert").textContent).toContain(message);
    expect(source.switchAgent).toHaveBeenCalledOnce();
    await openSession("b");
    expect(screen.queryByText(new RegExp(message))).toBeNull();
  },
);

test("agent names stay distinct when a name already contains another agent’s id suffix", async () => {
  const { user } = start([
    first,
    second,
    { ...second, id: "two" },
    { ...second, id: "three", name: "Opal (opal)" },
    { ...second, id: "four", name: "Opal (opal) (three)" },
  ]);
  await openSession();
  await user.click(picker());
  const labels = (await screen.findAllByRole("option")).map((option) => option.textContent);
  expect(labels).toEqual([
    "Quill",
    "Opal (opal)",
    "Opal (two)",
    "Opal (opal) (three)",
    "Opal (opal) (three) (four)",
  ]);
});

test("the open palette drops and restores Switch agent as availability changes", async () => {
  const { user, source } = start();
  await openSession();
  await user.keyboard("{Control>}k{/Control}");
  const palette = await screen.findByRole("dialog", { name: "Command palette" });
  const option = () => within(palette).queryByRole("option", { name: "Switch agent…" });
  expect(option()).toBeTruthy();
  act(() => source.put({ sessions: [row({ state: "working" })] }));
  expect(option()).toBeNull();
  act(() => source.put({ sessions: [row()] }));
  expect(option()).toBeTruthy();
  const load = deferred<Outcome<Agent[]>>();
  source.listAgents.mockReturnValueOnce(load.promise);
  act(() => listAgents(source));
  expect(option()).toBeNull();
  await act(async () => load.resolve(ok([first, second])));
  expect(option()).toBeTruthy();
});

test.each(["busy", "agent", "connection"])(
  "Switch rechecks the latest %s state before submitting",
  async (change) => {
    const { user, source } = start();
    await openSession();
    await choose(user);
    const submit = button("Switch");
    if (change === "connection") {
      const current = source.getConnection();
      if (current.source !== "server") throw Error();
      vi.spyOn(source, "getConnection").mockReturnValueOnce({ ...current, live: false });
    } else {
      const current = source.getState()!;
      const changed = change === "busy" ? row({ state: "working" }) : row({ agent: second.id });
      vi.spyOn(source, "getState").mockReturnValueOnce({ ...current, sessions: [changed] });
    }
    fireEvent.click(submit);
    expect(source.switchAgent).not.toHaveBeenCalled();
  },
);

test("an old successful request cannot close a new confirmation after reconnect", async () => {
  const { source, user } = start();
  const pending = deferred<Outcome<void>>();
  source.switchAgent.mockReturnValueOnce(pending.promise);
  await openSession();
  await choose(user);
  await user.click(button("Switch"));
  await act(async () => source.reconnect());
  await closed();
  const dialog = await choose(user);
  await act(async () => pending.resolve(ok(undefined)));
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(button("Switch").disabled).toBe(false);
});

test("an unknown offered mode leaves the decision to the server", async () => {
  const { user } = start([
    first,
    { ...second, modes: [{ mode: "future" as never, enforcedBy: "agent" }] },
  ]);
  await openSession();
  const dialog = await choose(user);
  expect(button("Switch").disabled).toBe(false);
  expect(dialog.textContent).not.toContain("expected mode");
});
