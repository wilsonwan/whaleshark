import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import type { Result } from "@whaleshark/protocol";
import { SourceProvider, type SessionSource } from "../sessions/data";
import { createMockSource } from "../sessions/mock";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { deferred } from "../test/agents";
import { liveSource, onLocal, restart, result } from "../test/server";
import { useRepository } from "./Repository";
import { project } from "../test/sessions";
import { createWorkspace } from "../machines/workspace";
import { ProjectsPage } from "../settings/ProjectsPage";
import { McpPage } from "./McpPage";
import { sampleDirectory } from "./mock";
import { stale, uncertain } from "./source";
import { problems, refusal } from "./preview";

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const sample = () => createMockSource({ projects: [project("p1")], sessions: [] });
function toggleFile() {
  click("Actions for p1");
  fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /MCP file in this repository/ }));
}
const p1 = project("p1");
function RepositoryFile({ machine }: { machine: string }) {
  const { label, toggle, panel } = useRepository(p1, { id: machine, name: machine });
  return (
    <>
      <button onClick={toggle}>{label}</button>
      {panel}
    </>
  );
}
function mount(source: SessionSource, projects = false) {
  return render(
    <SourceProvider source={source}>{projects ? <ProjectsPage /> : <McpPage />}</SourceProvider>,
  );
}
const command = {
  kind: "command",
  command: "sample",
  args: ["one two", "three\u202e\u200b"],
  env: { TOKEN: "hidden-text" },
  secretEnv: [{ name: "KEY", set: true }],
} as const;
function entry(id: string, args: string[] = [...command.args]) {
  return {
    id,
    name: "entry" + id,
    agent: "other",
    file: "sample.json",
    transport: {
      ...command,
      args,
      secretEnv: [...command.secretEnv],
    },
  };
}

test("scan groups reasons, hides values, reviews a keyboard selection and matches mixed results by id", async () => {
  const source = sample();
  const found = ["a", "b", "c", "d", "e", "f"].map((id) => entry(id));
  const scan = vi
    .spyOn(source, "scanMcp")
    .mockResolvedValue(
      ok({ found: [...found, { agent: "other", file: "sample.json", reason: "Unreadable" }] }),
    );
  const send = vi.spyOn(source, "importMcp").mockResolvedValue(
    ok({
      servers: [
        { id: "d", error: "not_found" },
        { id: "b", error: "conflict" },
        { id: "a", server: sampleDirectory().servers[0]! },
        { id: "c", error: "limit_reached" },
        { id: "e", error: "invalid_params" },
      ],
    }),
  );
  const change = vi.spyOn(source, "changeMcp");
  mount(source);
  const user = userEvent.setup();
  expect(scan).not.toHaveBeenCalled();
  const opener = button("Import from agent");
  await user.click(opener);
  expect(screen.getByText("Unreadable")).toBeTruthy();
  expect(screen.getByRole("group", { name: "other · sample.json" })).toBeTruthy();
  expect(button("Review selection").disabled).toBe(true);
  expect(document.body.innerHTML).not.toContain("hidden-text");
  const boxes = screen.getAllByRole("checkbox");
  expect(boxes).toHaveLength(6);
  boxes[0]!.focus();
  await user.keyboard(" ");
  for (const box of boxes.slice(1, 5)) fireEvent.click(box);
  click("Review selection");
  expect(screen.getByRole("dialog").querySelectorAll("[data-hidden-character]")).toHaveLength(10);
  expect(screen.getByRole("dialog").textContent).toContain("KEY · Set at scan");
  expect(send).not.toHaveBeenCalled();
  click("Back to selection");
  expect(screen.queryByText("Confirm import")).toBeNull();
  click("Review selection");
  await user.click(button("Confirm import"));
  expect(send).toHaveBeenCalledExactlyOnceWith(
    { connection: source.getConnection(), directory: source.getState()!.mcp },
    ["a", "b", "c", "d", "e"],
  );
  for (const message of Object.values(problems))
    expect(screen.getByRole("dialog").textContent).toContain(message);
  expect(screen.getByText(/Imported/).textContent).toContain("entrya");
  expect(change).not.toHaveBeenCalled();
  await user.click(button("Done"));
  await waitFor(() => expect(document.activeElement).toBe(opener));
});

test("leaving discards a late scan, and empty, refused and oversized scans never offer a partial result", async () => {
  const source = sample();
  const late = deferred<Outcome<Result<"mcp.scanImports">>>();
  const scan = vi
    .spyOn(source, "scanMcp")
    .mockReturnValueOnce(late.promise)
    .mockResolvedValueOnce(ok({ found: [] }))
    .mockResolvedValueOnce(failed("private"))
    .mockResolvedValueOnce(ok({ found: [entry("a"), entry("b".repeat(65))] }));
  mount(source);
  const user = userEvent.setup();
  await user.click(button("Import from agent"));
  await user.keyboard("{Escape}");
  await user.click(button("Import from agent"));
  await act(async () => late.resolve(ok({ found: [entry("a")] })));
  expect(screen.getByText("No servers found.")).toBeTruthy();
  for (let i = 0; i < 2; i++) {
    await user.keyboard("{Escape}");
    await user.click(button("Import from agent"));
    expect(screen.getByText(refusal)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.body.textContent).not.toContain("private");
  }
  expect(scan).toHaveBeenCalledTimes(4);
});

test("repository files are read on demand and Add uses an independent off definition without values", async () => {
  const source = sample();
  const read = vi.spyOn(source, "repoMcp").mockResolvedValue(
    ok({
      files: [
        { file: "other.json", reason: "Cannot parse" },
        { file: ".mcp.json", servers: [entry("a")] },
      ],
    }),
  );
  const change = vi.spyOn(source, "changeMcp");
  const imports = vi.spyOn(source, "importMcp");
  mount(source, true);
  expect(read).not.toHaveBeenCalled();
  toggleFile();
  await screen.findByText("Cannot parse");
  expect(screen.getByText(/Whaleshark never starts/)).toBeTruthy();
  expect(document.body.innerHTML).not.toContain("hidden-text");
  expect(read.mock.calls[0]?.[1]).toBe("p1");
  click(/Add to my servers/);
  expect(screen.getByLabelText<HTMLInputElement>("Command").value).toBe("sample");
  expect(screen.queryByLabelText("Offer by default")).toBeNull();
  click("Review definition");
  expect(change).not.toHaveBeenCalled();
  click("Confirm and save");
  await screen.findByText(/Server added/);
  expect(change.mock.calls[0]?.[1]).toEqual({
    method: "mcp.add",
    params: {
      name: "entrya",
      enabled: false,
      transport: {
        kind: "command",
        command: "sample",
        args: command.args,
        env: {},
        secretEnv: ["KEY", "TOKEN"],
      },
    },
  });
  expect(imports).not.toHaveBeenCalled();
  expect(read).toHaveBeenCalledOnce();
});

async function copying(count?: number) {
  const workspace = createWorkspace({});
  const stop = workspace.store.start();
  onTestFinished(() => {
    stop();
    workspace.close();
  });
  await waitFor(() => expect(workspace.source.getState()?.machines.length).toBeGreaterThan(1));
  const local = workspace.source.forMachine!("local");
  const remote = workspace.source.forMachine!("000000000001");
  if (count !== undefined) {
    const directory = local.getState()!.mcp!;
    directory.servers = Array.from({ length: count }, (_, i) => ({
      ...directory.servers[0]!,
      name: "saved" + i,
      id: "s" + i,
    }));
  }
  const change = vi.spyOn(local, "changeMcp");
  const here = vi.spyOn(remote, "changeMcp");
  const view = mount(local);
  click("Copy from connection");
  click(/From build-linux/);
  for (const box of screen.getAllByRole("checkbox")) fireEvent.click(box);
  click("Review selection");
  expect(screen.getByRole("dialog").textContent).toContain("https://localhost:443");
  expect(screen.getByRole("dialog").textContent).toContain(
    "Sign in again and enter secrets on this machine.",
  );
  expect(change).not.toHaveBeenCalled();
  return { local, remote, change, here, view };
}
test("copy sends one off definition at a time, strips status, set flags and switches, and retains success", async () => {
  const { change, here } = await copying();
  const first = deferred<Outcome<void>>();
  change.mockReturnValueOnce(first.promise).mockResolvedValueOnce(failed("private"));
  click("Confirm copy");
  expect(change).toHaveBeenCalledOnce();
  await act(async () => first.resolve(ok(undefined)));
  expect(change.mock.calls.map((call) => call[1])).toEqual([
    {
      method: "mcp.add",
      params: {
        name: "docs",
        enabled: false,
        transport: {
          kind: "command",
          command: "sample-docs",
          args: ["--local"],
          env: {},
          secretEnv: ["KEY"],
        },
      },
    },
    {
      method: "mcp.add",
      params: {
        name: "tasks",
        enabled: false,
        transport: {
          kind: "http",
          url: "https://localhost/tasks",
          auth: "oauth",
          headers: {},
          secretHeaders: [],
        },
      },
    },
  ]);
  expect(here).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog").textContent).toMatch(/Copied.*Copy refused/);
  expect(document.body.textContent).not.toContain("private");
});
test.each(["remote", "lost"])("copy stops between writes on %s", async (which) => {
  const { remote, change } = await copying();
  const first = deferred<Outcome<void>>();
  change.mockReturnValueOnce(first.promise);
  click("Confirm copy");
  if (which !== "lost") {
    const next = { ...remote.getConnection() };
    vi.spyOn(remote, "getConnection").mockReturnValue(next);
  }
  await act(async () =>
    first.resolve(which === "lost" ? failed(uncertain, "uncertain") : ok(undefined)),
  );
  expect(change).toHaveBeenCalledOnce();
  if (which === "lost") {
    expect(screen.getByRole("dialog").textContent).toContain(uncertain);
    click("Done");
    expect(button("Add server").disabled).toBe(true);
  } else if (which === "remote") expect(screen.getByRole("dialog").textContent).toContain(stale);
});

test("a lost import remains blocked after closing until directory reconciliation", async () => {
  const source = sample();
  const send = vi.spyOn(source, "importMcp").mockResolvedValue(failed(uncertain, "uncertain"));
  mount(source);
  click("Import from agent");
  fireEvent.click(await screen.findByRole("checkbox"));
  click("Review selection");
  click("Confirm import");
  await screen.findByRole("dialog", { name: "Results" });
  click("Done");
  expect(button("Import from agent").disabled).toBe(true);
  expect(button("Add server").disabled).toBe(true);
  expect(send).toHaveBeenCalledOnce();
});

test("repository reading handles errors, empty files, removal and late replies without rescanning", async () => {
  const source = sample();
  const late = deferred<Outcome<Result<"mcp.repoFiles">>>();
  const read = vi
    .spyOn(source, "repoMcp")
    .mockResolvedValueOnce(failed("private"))
    .mockResolvedValueOnce(ok({ files: [] }))
    .mockReturnValueOnce(late.promise);
  mount(source, true);
  const toggle = toggleFile;
  toggle();
  await screen.findByText(refusal);
  toggle();
  toggle();
  await screen.findByText("No repository MCP files found.");
  toggle();
  toggle();
  expect(screen.getByText(/Reading repository/)).toBeTruthy();
  act(() => source.remove({ projects: ["p1"] }));
  await act(async () => late.resolve(ok({ files: [{ file: "late", reason: "discarded" }] })));
  expect(screen.queryByText("discarded")).toBeNull();
  expect(read).toHaveBeenCalledTimes(3);
});

test("a changed source invalidates a copy before dispatch and Escape restores focus", async () => {
  const { remote, change } = await copying();
  const user = userEvent.setup();
  const target = { connection: remote.getConnection(), directory: remote.getState()!.mcp! };
  await act(async () => {
    await remote.changeMcp!(target, { method: "mcp.remove", params: { id: "docs" } });
  });
  await screen.findByText(stale);
  expect(screen.queryByText("Confirm copy")).toBeNull();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(button("Copy from connection")));
  expect(change).not.toHaveBeenCalled();
});

test("closing a pending import prevents another Add until the reply, then sync releases a lost write", async () => {
  const source = sample();
  const late = deferred<Outcome<Result<"mcp.importServers">>>();
  vi.spyOn(source, "importMcp").mockReturnValueOnce(late.promise);
  const view = mount(source);
  click("Import from agent");
  fireEvent.click(await screen.findByRole("checkbox"));
  click("Review selection");
  click("Confirm import");
  view.unmount();
  mount(source);
  expect(button("Import from agent").disabled).toBe(true);
  await act(async () => late.resolve(ok({ servers: [] })));
  expect(screen.getByText(uncertain)).toBeTruthy();
  expect(button("Add server").disabled).toBe(true);
  await act(async () => {
    await source.changeMcp!(
      { connection: source.getConnection(), directory: source.getState()!.mcp! },
      { method: "mcp.remove", params: { id: "docs" } },
    );
  });
  expect(button("Import from agent").disabled).toBe(false);
  expect(screen.queryByText(uncertain)).toBeNull();
});

test("a new project machine discards an outstanding preview and does not read automatically", async () => {
  const first = sample();
  const next = sample();
  const late = deferred<Outcome<Result<"mcp.repoFiles">>>();
  vi.spyOn(first, "repoMcp").mockReturnValueOnce(late.promise);
  const read = vi.spyOn(next, "repoMcp");
  const view = mount(first, true);
  toggleFile();
  view.rerender(
    <SourceProvider source={next}>
      <ProjectsPage />
    </SourceProvider>,
  );
  await act(async () => late.resolve(ok({ files: [{ file: "old.json", reason: "old preview" }] })));
  expect(screen.queryByText("old preview")).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

async function reviewImport(source: SessionSource) {
  mount(source);
  click("Import from agent");
  fireEvent.click(await screen.findByRole("checkbox"));
  click("Review selection");
  return button("Confirm import");
}

test("a disconnected import reports uncertainty after the fresh directory arrives", async () => {
  const entity = () => ({ kind: "mcp" as const, id: "machine", seq: 1, data: sampleDirectory() });
  const { source, fake } = await liveSource({ entities: [entity()] });
  mount(source);
  click("Import from agent");
  await act(async () => fake.replyTo("mcp.scanImports", result({ found: [entry("a")] })));
  fireEvent.click(screen.getByRole("checkbox"));
  click("Review selection");
  click("Confirm import");
  await act(async () => {
    fake.setState({ state: "connecting", ...onLocal });
    fake.replyTo("mcp.importServers", { outcome: "failure", reason: "connection_lost" });
  });
  expect(screen.queryByText("Import from agent")).toBeNull();
  await act(async () => restart(fake, [entity()]));
  expect(screen.getByText(/uncertain/)).toBeTruthy();
  click("Dismiss");
  expect(screen.queryByText(/uncertain/)).toBeNull();
  expect(button("Import from agent").disabled).toBe(false);
  expect(fake.waiting()).not.toContain("mcp.importServers");
  source.close();
});

test("review marks default-ignorable argument characters including supplementary code points", async () => {
  const source = sample();
  const row = entry("a", ["a\u00ad\u034f\u115f\u180e\u200b\u202e\ufe0f\u{e0100}b"]);
  vi.spyOn(source, "scanMcp").mockResolvedValue(ok({ found: [row] }));
  await reviewImport(source);
  expect(
    [...screen.getByRole("dialog").querySelectorAll("[data-hidden-character]")].map((el) =>
      el.getAttribute("data-hidden-character"),
    ),
  ).toEqual(["U+00AD", "U+034F", "U+115F", "U+180E", "U+200B", "U+202E", "U+FE0F", "U+E0100"]);
});

test("repository Add distinguishes namesakes by machine", async () => {
  const source = sample();
  render(
    <SourceProvider source={source}>
      {["East", "West"].map((machine) => (
        <RepositoryFile key={machine} machine={machine} />
      ))}
    </SourceProvider>,
  );
  for (const machine of ["East", "West"]) click(new RegExp("MCP file.*" + machine));
  await screen.findAllByText("Add to my servers");
  for (const machine of ["East", "West"])
    expect(button("Add to my servers: repo-notes from .mcp.json in p1 on " + machine)).toBeTruthy();
});

test("a second confirmation before redraw cannot submit a pending import twice", async () => {
  const source = sample();
  const send = vi.spyOn(source, "importMcp");
  const confirm = await reviewImport(source);
  const reply = deferred<Outcome<Result<"mcp.importServers">>>();
  send.mockReturnValue(reply.promise);
  act(() => {
    confirm.click();
    confirm.click();
  });
  expect(send).toHaveBeenCalledOnce();
  await act(async () => reply.resolve(ok({ servers: [{ id: "1", error: "conflict" }] })));
});

test("confirmation checks the reviewed connection before the next render", async () => {
  const source = sample();
  const send = vi.spyOn(source, "importMcp");
  const confirm = await reviewImport(source);
  vi.spyOn(source, "getConnection").mockReturnValue({ ...source.getConnection() });
  fireEvent.click(confirm);
  expect(send).not.toHaveBeenCalled();
  expect(screen.getByText(stale)).toBeTruthy();
});

test("duplicate import result ids leave the outcome uncertain", async () => {
  const source = sample();
  vi.spyOn(source, "importMcp").mockImplementation(async (_, found) => {
    const id = found[0]!;
    return ok({
      servers: [
        { id, error: "conflict" },
        { id, server: sampleDirectory().servers[0]! },
      ],
    });
  });
  fireEvent.click(await reviewImport(source));
  const dialog = await screen.findByRole("dialog", { name: "Results" });
  expect(dialog.textContent).toContain(uncertain);
  expect(dialog.textContent).not.toContain("Imported");
  click("Done");
  expect(button("Import from agent").disabled).toBe(true);
});

test("closing a copy while its first write is pending stops subsequent writes", async () => {
  const { change } = await copying();
  const first = deferred<Outcome<void>>();
  change.mockReturnValueOnce(first.promise);
  click("Confirm copy");
  expect(change).toHaveBeenCalledOnce();
  click("Cancel");
  await act(async () => first.resolve(ok(undefined)));
  expect(change).toHaveBeenCalledOnce();
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("copy checks destination connection identity again between writes", async () => {
  const { local, change } = await copying();
  const first = deferred<Outcome<void>>();
  change.mockReturnValueOnce(first.promise);
  click("Confirm copy");
  const replacement = { ...local.getConnection() };
  vi.spyOn(local, "getConnection").mockReturnValue(replacement);
  await act(async () => first.resolve(ok(undefined)));
  expect(change).toHaveBeenCalledOnce();
  expect(screen.getByRole("dialog").textContent).toContain(stale);
});

test.each(["unsynced", "external"])(
  "copy stops at the last free slot with %s changes",
  async (mode) => {
    const { local, change } = await copying(mode === "unsynced" ? 49 : 48);
    const first = deferred<Outcome<void>>();
    change.mockReturnValueOnce(first.promise);
    click("Confirm copy");
    expect(change).toHaveBeenCalledOnce();
    if (mode === "external") {
      const list = local.getState()!.mcp!.servers;
      for (const id of ["added", "external"]) list.push({ ...list[0]!, id, name: id });
    }
    await act(async () => first.resolve(ok(undefined)));
    expect(change).toHaveBeenCalledOnce();
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Copied");
    expect(dialog.textContent).toContain(problems.limit_reached);
  },
);
