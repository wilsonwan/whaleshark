import { act, screen, waitFor } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { ok } from "../sessions/project-actions";
import { agentWith, allCapabilities, deferred, openSession, startApp } from "../test/agents";
import { session } from "../test/sessions";
import type { Agent } from "../sessions/data";

describe("the agent list of a source", () => {
  test("is asked for once when a session view is shown, and again each time the app connects", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done" })] });
    await waitFor(() => expect(source.listAgents).toHaveBeenCalledTimes(1));
    await openSession();
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeNull());
    expect(source.listAgents).toHaveBeenCalledTimes(2);
    act(() => source.reconnect());
    await waitFor(() => expect(source.listAgents).toHaveBeenCalledTimes(3));
  });

  test("is asked for again when another session is shown", async () => {
    const { source } = startApp({
      sessions: [session("a", { state: "done" }), session("b", { state: "done" })],
    });
    await waitFor(() => expect(source.listAgents).toHaveBeenCalledTimes(1));
    await openSession("a");
    await waitFor(() => expect(source.listAgents).toHaveBeenCalledTimes(2));
    await openSession("b");
    await waitFor(() => expect(source.listAgents).toHaveBeenCalledTimes(3));
  });

  test("drops a reply that a newer listing has passed", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done" })] });
    const old = deferred<ReturnType<typeof ok<readonly Agent[]>>>();
    source.listAgents.mockReturnValueOnce(old.promise);
    await openSession();
    act(() => source.reconnect());
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeNull());
    await act(async () => old.resolve(ok([agentWith("sample-ready", {})])));
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeNull();
  });

  test("keeps what the last listing said while a newer one is on its way", async () => {
    const { source } = startApp({ sessions: [session("a", { state: "done" })] });
    await openSession();
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeNull());
    source.listAgents.mockReturnValue(new Promise(() => {}));
    const before = source.listAgents.mock.calls.length;
    act(() => source.reconnect());
    await waitFor(() => expect(source.listAgents).toHaveBeenCalledTimes(before + 1));
    expect(screen.queryByRole("combobox", { name: "Model" })).not.toBeNull();
  });

  test("says an agent offers nothing until a listing says so", async () => {
    const { source } = startApp({
      sessions: [session("a", { state: "done" })],
      agents: [agentWith("sample-ready", allCapabilities)],
    });
    source.listAgents.mockReturnValue(new Promise(() => {}));
    await openSession();
    await screen.findByRole("textbox", { name: "Message" });
    expect(screen.queryByRole("combobox", { name: "Model" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Context: / })).toBeNull();
  });
});
