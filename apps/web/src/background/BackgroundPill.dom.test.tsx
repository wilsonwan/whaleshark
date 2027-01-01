import { setSummaryRows } from "../test/summary";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { SessionBackground, SessionPort, Terminal } from "@whaleshark/protocol";
import { currentView, getHistory, showView } from "../history";
import { failed, ok } from "../sessions";
import { createMockTerminalSource, renderApp } from "../test/app";
import { connectedState, liveSource, result, sessionEntity } from "../test/server";
import { createMockSource, type ItemDraft, project, session, T0 } from "../test/sessions";
import { terminalRecord } from "../test/terminals";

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

const local = { port: 4321, program: "http.server", stopToken: "first", source: "agent" } as const;
const newFeatures = ["session-ports", "session-servers"];

async function activity({
  features = newFeatures,
  terminals = [] as Terminal[],
  background = [] as SessionBackground[],
  discover = true,
} = {}) {
  const { fake, source } = await liveSource({
    state: connectedState(1, "1", features),
    entities: [
      { kind: "project", id: "p1", seq: 1, data: { path: "/code/shop", name: "Shop" } },
      sessionEntity("s1", 1, { background }),
      {
        kind: "settings",
        id: "machine",
        seq: 1,
        data: {
          defaultPermissionMode: "ask",
          defaultProjectTrust: "ask",
          allowPortForwardStreams: false,
          discoverSessionPorts: discover,
        },
      },
    ],
  });
  if (fake.waiting().includes("terminals.list")) {
    await act(async () => fake.replyTo("terminals.list", result({ terminals })));
  }
  const shell = createMockTerminalSource(source, terminals);
  const app = renderApp({ source, terminals: shell });
  await act(async () => showView({ kind: "session", id: "s1" }));
  await screen.findByRole("region", { name: "Conversation" });
  const answer = (...ports: SessionPort[]) =>
    act(async () => fake.replyTo("ports.list", result({ ports })));
  return { ...app, fake, source, shell, answer };
}

test("a terminal alone opens the list and only a foreground command marks the session as working", async () => {
  const idle = terminalRecord({ name: "Terminal 2", title: "Shop" });
  const { user, fake, shell, answer } = await activity({ terminals: [idle] });
  expect(screen.queryByTitle("Terminal command running")).toBeNull();
  await user.click(await pill("Terminals and servers"));
  expect(list().getByRole("button", { name: /Terminal 2 Ready · Shop/ })).toBeTruthy();
  await answer({ port: 4321, source: "terminal", program: "http.server", terminal: idle.id });
  expect(list().getByText("Terminal 2 · http.server")).toBeTruthy();
  const change = (terminal: Terminal) =>
    act(() => {
      shell.change(terminal.id, terminal);
      fake.emit({ kind: "event", connection: 1, name: "terminals.changed", data: { terminal } });
    });
  change({ ...idle, foreground: "runner" });
  expect(list().getByRole("button", { name: /Terminal 2 Running · runner/ })).toBeTruthy();
  expect((await screen.findAllByTitle("Terminal command running"))[0]!.className).toContain(
    "text-working",
  );
  change({ ...idle, foreground: undefined });
  expect(screen.queryByTitle("Terminal command running")).toBeNull();
  expect(list().getByText(/Ready · Shop/)).toBeTruthy();
});

test("unmatched servers have their own section and a keyboard stop cannot open a page or repeat", async () => {
  setSummaryRows(false, "servers");
  const { user, fake, answer } = await activity();
  expect(fake.waiting()).not.toContain("ports.list");
  await user.click(await pill("Servers"));
  await answer(local, { port: 5555, program: "shop" });
  expect(list().getByText("Agent · http.server")).toBeTruthy();
  expect(list().getByText("In the session folder · shop")).toBeTruthy();
  expect(list().getByText("Port forwarding is off.")).toBeTruthy();
  expect(list().queryByRole("button", { name: "Stop localhost:5555" })).toBeNull();
  const stop = list().getByRole("button", { name: "Stop localhost:4321" });
  stop.focus();
  await user.keyboard("{Enter}");
  expect(list().getByText("Stopping…")).toBeTruthy();
  const pending = list().getByRole("button", { name: "Stopping… localhost:4321" });
  expect(pending.hasAttribute("disabled")).toBe(true);
  await user.click(pending);
  expect(fake.requests.filter(({ method }) => method === "ports.stop")).toMatchObject([
    { params: { session: "s1", stopToken: "first" }, options: { connection: 1 } },
  ]);
  await act(async () => fake.replyTo("ports.stop", result({})));
  await answer();
  expect(list().queryByText("localhost:4321")).toBeNull();
  expect(list().getByText(/Pages will appear/)).toBeTruthy();
});

test("a failed stop refreshes the target before retry while the command keeps its own Stop", async () => {
  const { user, fake, answer } = await activity({ background: [dev] });
  await user.click(await pill("1 running"));
  await answer({ ...local, background: "dev" });
  expect(list().getAllByText("localhost:4321")).toHaveLength(1);
  expect(list().queryByText("Port 4321")).toBeNull();
  const stop = () => list().getByRole("button", { name: "Stop localhost:4321" });
  stop().focus();
  await user.keyboard(" ");
  await act(async () =>
    fake.replyTo("ports.stop", { outcome: "error", code: "changed", message: "Changed." }),
  );
  expect(list().queryByRole("button", { name: "Stop localhost:4321" })).toBeNull();
  expect(list().getByRole("button", { name: "Stop pnpm dev" }).hasAttribute("disabled")).toBe(
    false,
  );
  await answer({ ...local, stopToken: "fresh" });
  expect(list().getByRole("alert").textContent).toContain("listener changed");
  await user.click(stop());
  expect(fake.requests.find(({ method }) => method === "ports.stop")?.params).toEqual({
    session: "s1",
    stopToken: "fresh",
  });
  await act(async () =>
    fake.replyTo("ports.stop", {
      outcome: "error",
      code: "busy",
      message: "The program is still running.",
    }),
  );
  await answer({ ...local, stopToken: "fresh" });
  expect(list().getByRole("alert").textContent).toContain("still running");
  expect(stop().hasAttribute("disabled")).toBe(false);
});

test("discovery off preserves command controls without a listener lookup", async () => {
  const { user, fake } = await activity({ background: [dev], discover: false });
  await user.click(await pill("1 running"));
  list().getByText("Find local servers is off.");
  expect(fake.waiting()).not.toContain("ports.list");
  list().getByRole("button", { name: "Stop pnpm dev" });
});

test("the activity list distinguishes an unsupported host, a failed lookup and no servers", async () => {
  const { user, fake, answer } = await activity();
  await user.click(await pill("Servers"));
  await act(async () =>
    fake.replyTo("ports.list", {
      outcome: "error",
      code: "unsupported",
      message: "No host facility",
    }),
  );
  expect(list().getByRole("alert").textContent).toContain("Linux host");
  await user.click(list().getByRole("button", { name: "Retry" }));
  await act(async () =>
    fake.replyTo("ports.list", { outcome: "error", code: "internal", message: "Lookup failed" }),
  );
  expect(list().getByRole("alert").textContent).toContain("Could not look up local servers");
  await user.click(list().getByRole("button", { name: "Retry" }));
  await answer();
  expect(list().queryByRole("alert")).toBeNull();
  list().getByText(/Pages will appear/);
});

test("on an older server only the matching command gets its port and control", async () => {
  const { user, source, fake, answer } = await activity({
    features: ["session-ports"],
    background: [dev],
  });
  await user.click(await pill("1 running"));
  await answer({ ...local, background: "dev" });
  expect(within(rowOf("pnpm dev")).getByText("Port 4321")).toBeTruthy();
  list().getByRole("button", { name: "Stop pnpm dev" });
  expect(list().queryByRole("button", { name: /Stop localhost/ })).toBeNull();
  expect((await source.stopPort("s1", "first", 1)).ok).toBe(false);
  expect(fake.waiting()).not.toContain("ports.stop");
});
