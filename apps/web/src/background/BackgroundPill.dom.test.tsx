import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { SessionBackground } from "@whaleshark/protocol";
import { currentView, getHistory, showView } from "../history";
import { failed, ok } from "../sessions";
import { renderApp } from "../test/app";
import { createMockSource, type ItemDraft, project, session, T0 } from "../test/sessions";

const dev: SessionBackground = {
  id: "dev",
  kind: "command",
  text: "pnpm dev",
  since: T0,
  canStop: true,
};
const watcher: SessionBackground = {
  id: "watch",
  kind: "other",
  text: "Watch the log",
  since: T0 + 1,
  canStop: false,
};
const run: ItemDraft = {
  kind: "subagent",
  id: "run",
  time: T0 + 2,
  name: "Reviewer",
  description: "Read the change",
  status: "running",
  progress: { tokens: 5, toolUses: 1, lastTool: "Read", summary: "Reading the names" },
  result: null,
  resultCut: false,
  duration: null,
  depth: null,
};

async function start(background: readonly SessionBackground[], timeline: ItemDraft[] = []) {
  const source = createMockSource({
    projects: [project("p1")],
    sessions: [
      session("a", { background }),
      session("b", { parent: "a", state: "working", title: "Writer" }),
      session("c"),
    ],
    timelines: { a: timeline },
  });
  const app = renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  await screen.findByRole("region", { name: "Conversation" });
  return { ...app, source };
}

const pill = (name: string) => screen.findByRole("button", { name });
const list = () => within(screen.getByRole("dialog", { name: "Running in the background" }));
const rowOf = (name: string) => list().getByText(name).closest("li")!;

test("a pill counts what runs, and there is none where nothing does", async () => {
  await start([dev, { ...watcher, end: { at: T0 + 5, how: "done" } }], [run]);
  await pill("3 running");
  await act(async () => showView({ kind: "session", id: "c" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /running/ })).toBeNull());
});

test("the list says what each is and does, and has a stop only where there is one", async () => {
  const { user, source } = await start([dev, watcher], [run]);
  vi.spyOn(source, "listPorts").mockResolvedValue(
    ok([{ port: 5173, background: "dev" }, { port: 8000 }]),
  );
  await user.click(await pill("4 running"));
  await within(rowOf("pnpm dev")).findByText("Port 5173");
  expect(screen.queryByText("Port 8000")).toBeNull();
  expect(rowOf("Read the change").textContent).toContain("Reading the names");
  expect(within(rowOf("Watch the log")).queryByRole("button")).toBeNull();
  await user.click(within(rowOf("Writer")).getByRole("button", { name: "Writer" }));
  await waitFor(() => expect(currentView(getHistory())).toEqual({ kind: "session", id: "b" }));
});

test("a stop asks nothing, says at once that it stops, and what ended stays until the list closes", async () => {
  const { user, source } = await start([dev]);
  let reply!: () => void;
  const stop = source.stopBackground;
  vi.spyOn(source, "stopBackground").mockImplementation(async (...args) => {
    await new Promise<void>((resolve) => (reply = resolve));
    return stop(...args);
  });
  await user.click(await pill("2 running"));
  await user.click(within(rowOf("pnpm dev")).getByRole("button", { name: "Stop pnpm dev" }));
  within(rowOf("pnpm dev")).getByRole("button", { name: "Stopping… pnpm dev" });
  await act(async () => reply());
  await waitFor(() => expect(rowOf("pnpm dev").textContent).toContain("Stopped"));
  expect(within(rowOf("pnpm dev")).queryByRole("button")).toBeNull();
  await user.keyboard("{Escape}");
  await user.click(await pill("1 running"));
  await waitFor(() => rowOf("Writer"));
  expect(list().queryByText("pnpm dev")).toBeNull();
});

test("a stop that did not work says so in its row and can be tried again", async () => {
  const { user, source } = await start([dev]);
  vi.spyOn(source, "stopBackground").mockResolvedValue(failed("Codex could not stop it"));
  await user.click(await pill("2 running"));
  await user.click(screen.getByRole("button", { name: "Stop pnpm dev" }));
  expect((await within(rowOf("pnpm dev")).findByRole("alert")).textContent).toBe(
    "Codex could not stop it",
  );
  screen.getByRole("button", { name: "Stop pnpm dev" });
});

test("a subagent opens its report", async () => {
  const { user } = await start([], [run]);
  await user.click(await pill("2 running"));
  await user.click(
    within(rowOf("Read the change")).getByRole("button", { name: "Read the change" }),
  );
  await screen.findByRole("tab", { name: "Subagents", selected: true });
  expect(screen.queryByRole("dialog", { name: "Running in the background" })).toBeNull();
});
