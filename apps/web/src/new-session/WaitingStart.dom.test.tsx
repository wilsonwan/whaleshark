import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, test, vi } from "vite-plus/test";
import { noCapabilities, type Agent } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { newSessionView, renderApp } from "../test/app";
import { project, session } from "../test/sessions";
import { goneText } from "./start";

const agent: Agent = {
  id: "a",
  name: "Agent a",
  state: "ready",
  version: null,
  message: null,
  modes: null,
  capabilities: noCapabilities,
};

async function waitingStart() {
  const source = createMockSource(
    { projects: [project("p1", "alpha")], sessions: [] },
    { agent: { reply: () => [], followUp: () => [] }, agents: [agent] },
  );
  vi.spyOn(source, "startSession").mockResolvedValue({ outcome: "started", session: "late" });
  const rendered = renderApp({ source });
  const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "Agent" }).textContent).not.toContain("Loading"),
  );
  await rendered.user.type(field(), "Hello");
  await rendered.user.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Starting the session"));
  return { ...rendered, source, field };
}

describe("a start waiting for its session", () => {
  test("opens the session when the source returns it archived", async () => {
    const { source } = await waitingStart();
    act(() =>
      source.put({ sessions: [session("late", { title: "Late", archivedAt: Date.now() })] }),
    );
    await waitFor(() => expect(document.querySelector('[data-view="session"]')).toBeTruthy());
    expect(within(screen.getByRole("main", { name: "Main" })).getByText("Late")).toBeTruthy();
  });

  test("ends with the failure line, the text kept, when the session is no longer on the server", async () => {
    const { source, field } = await waitingStart();
    act(() => source.remove({ sessions: ["late"] }));
    const line = await screen.findByText(goneText);
    expect(line.closest("[aria-live]")).toBeTruthy();
    expect(newSessionView()).toBeTruthy();
    expect(field().value).toBe("Hello");
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false);
  });
});
