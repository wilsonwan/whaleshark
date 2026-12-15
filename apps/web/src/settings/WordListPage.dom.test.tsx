import { DictationProvider } from "../dictation/source";
import { useTermWrite } from "./TermDialog";
import { connectedState, fakeServer } from "../test/server";
import { createDictationServerSource } from "../dictation/server-source";
import { act, renderHook, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { WordListTerm } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { createMockDictationSource, sampleDictation } from "../dictation/mock-source";
import { createWorkspace } from "../machines/workspace";
import { createMockSource } from "../sessions/mock";
import { appFailures, failed, ok, type Outcome } from "../sessions/project-actions";
import { openSettings, openWordList } from "../shell/overlays";
import { deferred } from "../test/agents";
import { renderApp } from "../test/app";
import { machinesConnected } from "../test/connections";
import { project } from "../test/sessions";

const mock = () => createMockDictationSource({ ticker: () => () => {} });
const button = (name: string) => screen.getByRole("button", { name });
const input = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const change = (name: string, value: string) =>
  fireEvent.change(input(name), { target: { value } });
const select = () => screen.getByRole("combobox", { name: "Word list" });

async function page(dictation = mock()) {
  const source = createMockSource({ projects: [project("p", "Example")], sessions: [] });
  const { user } = renderApp({ source, dictation });
  act(() => openSettings("word-list"));
  await screen.findByRole("dialog", { name: "Word list" });
  return { source, dictation, user };
}

test("choose a project, add, filter, edit and confirm deletion", async () => {
  const { user, dictation } = await page();
  expect(await screen.findByText("Personal (12 of 500)")).toBeTruthy();
  expect(screen.getByText(/sample data/)).toBeTruthy();
  await user.click(select());
  await user.click(await screen.findByRole("option", { name: "Example" }));
  expect(await screen.findByText("Example (0 of 500)")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Add term" })).toBeTruthy();
  const add = vi.spyOn(dictation, "addTerm");
  await user.click(button("Add term"));
  await waitFor(() => expect(document.activeElement).toBe(input("Term")));
  change("Term", "  Cafe\u0301   Name ");
  await user.click(button("Add spelling"));
  change("Heard as", "cafe, naym");
  await user.click(button("Add spelling"));
  await user.click(button("Remove spelling 2"));
  await user.click(button("Save"));
  expect(add).toHaveBeenCalledExactlyOnceWith({
    project: "p",
    term: "Café Name",
    heardAs: ["cafe, naym"],
  });
  expect(await screen.findByText("Example (1 of 500)")).toBeTruthy();
  await act(async () => {
    await dictation.addTerm({ project: "p", term: "Other", heardAs: [] });
  });
  expect(screen.getAllByRole("row")[1]?.textContent).toContain("OtherNone");
  change("Filter terms", "NAym");
  expect(screen.queryByText("Other")).toBeNull();
  expect(screen.getByText("Café Name")).toBeTruthy();
  change("Filter terms", "OTH");
  expect(screen.getByText("Other")).toBeTruthy();
  expect(screen.queryByText("Café Name")).toBeNull();
  change("Filter terms", "𐐀".repeat(65));
  expect(input("Filter terms").value).toBe("𐐀".repeat(64));
  change("Filter terms", "");
  await user.click(button("Edit Café Name"));
  expect(input("Heard as").value).toBe("cafe, naym");
  change("Term", "Renamed");
  await user.click(button("Save"));
  await user.click(await screen.findByRole("button", { name: "Delete Renamed" }));
  expect(screen.getByRole("dialog", { name: "Delete Renamed from Example?" })).toBeTruthy();
  await user.click(button("Delete"));
  await waitFor(() => expect(screen.queryByText("Renamed")).toBeNull());
  expect(screen.getByText("Example (1 of 500)")).toBeTruthy();
});

test("Escape and Cancel restore focus without adding, and a missing opener returns to the list", async () => {
  const { user, dictation } = await page();
  const opener = button("Add term");
  await user.click(opener);
  change("Term", "Unsent");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(document.activeElement).toBe(opener));
  await user.click(opener);
  expect(input("Term").value).toBe("");
  await user.click(button("Cancel"));
  await waitFor(() => expect(document.activeElement).toBe(opener));
  const result = await act(() =>
    dictation.addTerm({ project: null, term: "Transient", heardAs: [] }),
  );
  if (!result.ok) throw Error("Missing test term");
  await user.click(button("Edit Transient"));
  await act(() => dictation.removeTerm({ id: result.value.id }));
  await user.click(button("Save"));
  expect(await screen.findByText("The term does not exist")).toBeTruthy();
  await user.click(button("Cancel"));
  await waitFor(() => expect(document.activeElement).toBe(select()));
});

test("validates each spelling under its field and rejects multiline paste", async () => {
  const { user, dictation } = await page();
  const add = vi.spyOn(dictation, "addTerm");
  await user.click(button("Add term"));
  await user.click(button("Add spelling"));
  await user.click(button("Save"));
  expect(screen.getAllByText(/Use 1 to 64 characters/)).toHaveLength(2);
  change("Term", "𐐀".repeat(65));
  change("Heard as", "%%%");
  expect(screen.getByText("Use 1 to 64 characters.")).toBeTruthy();
  expect(screen.getByText("Include a letter or decimal digit.")).toBeTruthy();
  change("Term", "a\ud800");
  change("Heard as", "a b c d e");
  expect(screen.getByText("Use valid Unicode.")).toBeTruthy();
  expect(screen.getByText("Use at most 4 words.")).toBeTruthy();
  change("Term", "A\u0001");
  change("Heard as", "alpha");
  expect(screen.getByText(/Remove control characters/)).toBeTruthy();
  change("Term", "ALPHA");
  expect(screen.getByText(/differs from the term/)).toBeTruthy();
  await user.click(input("Heard as"));
  await user.paste("more\nwords");
  expect(screen.getByText(/Remove control characters/)).toBeTruthy();
  expect(add).not.toHaveBeenCalled();
  change("Term", "𐐀".repeat(64));
  change("Heard as", "a b c d");
  for (let i = 1; i < 8; i++) await user.click(button("Add spelling"));
  expect(screen.getAllByRole("textbox", { name: "Heard as" })).toHaveLength(8);
  expect(button("Add spelling").hasAttribute("disabled")).toBe(true);
  expect(screen.getAllByRole("alert")).toHaveLength(7);
});

test("reports conflicts, a concurrent full list and bounded write errors without repeat writes", async () => {
  const { user, dictation } = await page();
  await user.click(button("Add term"));
  change("Term", "whaleshark");
  await user.click(button("Save"));
  expect(screen.getByText("This term is already in this list")).toBeTruthy();
  change("Term", "whale shark");
  await user.click(button("Save"));
  expect(screen.getByText("Another term uses this spelling")).toBeTruthy();
  const pending = deferred<Outcome<WordListTerm>>();
  const write = vi.spyOn(dictation, "addTerm").mockReturnValueOnce(pending.promise);
  await user.click(button("Save"));
  await user.click(button("Save"));
  expect(write).toHaveBeenCalledTimes(1);
  await act(async () => pending.resolve(failed("full", "word_list_full")));
  expect(screen.getByText("This list is full. It holds 500 terms.")).toBeTruthy();
  dictation.failNext("🐋".repeat(301));
  await user.click(button("Save"));
  expect(screen.getByText("🐋".repeat(300))).toBeTruthy();
});

test("a full list disables adding and explains why", async () => {
  const dictation = mock();
  const snapshot = ok({
    terms: Array.from({ length: 500 }, (_, i) => ({
      id: String(i),
      term: "word" + i,
      heardAs: [],
      updated: i,
    })),
    project: null,
    limit: 500 as const,
  });
  vi.spyOn(dictation, "wordList").mockReturnValue({
    subscribe: () => () => {},
    snapshot: () => snapshot,
    refresh: vi.fn(),
  });
  const { user } = await page(dictation);
  expect(screen.getByText("Personal (500 of 500)")).toBeTruthy();
  const add = screen.getByText("Add term").closest("button")!;
  expect(add.getAttribute("aria-disabled")).toBe("true");
  await user.hover(add);
  expect(await screen.findByText("This list is full. It holds 500 terms.")).toBeTruthy();
});

test("an old server offers retry instead of showing an empty list", async () => {
  const dictation = mock();
  const failure = failed<never>("Missing", "unknown_method");
  const refresh = vi.fn();
  vi.spyOn(dictation, "wordList").mockReturnValue({
    subscribe: () => () => {},
    snapshot: () => failure,
    refresh,
  });
  const { user } = await page(dictation);
  expect(screen.getByText("Update the server to use word lists.")).toBeTruthy();
  expect(screen.queryByText(/No terms yet/)).toBeNull();
  await user.click(button("Try again"));
  expect(refresh).toHaveBeenCalledOnce();
});

test("unavailable shows the reason and never reads a list", async () => {
  const dictation = mock();
  dictation.setUnavailable("not-connected");
  const read = vi.spyOn(dictation, "wordList");
  await page(dictation);
  expect(screen.getByText("Not connected")).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Word list" })).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test("Projects opens the chosen machine's list using the server id", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  const machine = "000000000001";
  await machinesConnected(workspace.source, 2);
  const read = vi.spyOn(workspace.tools.get(machine)!.dictation, "wordList");
  const local = vi.spyOn(workspace.tools.get("local")!.dictation, "wordList");
  act(() => openSettings("projects"));
  await screen.findByRole("dialog", { name: "Projects" });
  const row = document.querySelector<HTMLElement>(`[data-project-id^="${machine}/"]`)!;
  await user.click(within(row).getByRole("button", { name: /^Actions for / }));
  await user.click(await screen.findByRole("menuitem", { name: "Word list" }));
  expect(
    await screen.findByText(/Personal terms are used in every dictation on build-linux/),
  ).toBeTruthy();
  const projectId = row.dataset.projectId!.slice(machine.length + 1);
  expect(read).toHaveBeenCalledExactlyOnceWith(projectId);
  const write = vi.spyOn(workspace.tools.get(machine)!.dictation, "addTerm");
  await user.click(button("Add term"));
  change("Term", "Remote");
  act(() => workspace.store.desktop.choose("local"));
  await waitFor(() => expect(workspace.source.getState()?.filter).toBe("local"));
  await user.click(button("Save"));
  expect(write).toHaveBeenCalledExactlyOnceWith({
    project: projectId,
    term: "Remote",
    heardAs: [],
  });
  expect(local).not.toHaveBeenCalled();
  await user.click(select());
  await user.click(await screen.findByRole("option", { name: "Personal" }));
  expect(read).toHaveBeenLastCalledWith(null);
  expect(local).not.toHaveBeenCalled();
});

test("removing the selected project closes its editor and drops the option", async () => {
  const { source, user } = await page();
  await user.click(select());
  await user.click(await screen.findByRole("option", { name: "Example" }));
  await user.click(button("Add term"));
  change("Term", "Project only");
  act(() => source.remove({ projects: ["p"] }));
  expect(await screen.findByText("Personal (12 of 500)")).toBeTruthy();
  expect(screen.queryByRole("dialog", { name: "Add term" })).toBeNull();
  await user.click(select());
  expect(await screen.findByRole("option", { name: "Personal" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "Example" })).toBeNull();
});

test("loading does not claim a list is empty and a failed read retries", async () => {
  const dictation = mock();
  const subscribe = vi.fn(() => () => {});
  vi.spyOn(dictation, "wordList").mockReturnValueOnce({
    subscribe,
    snapshot: () => null,
    refresh: vi.fn(),
  });
  const { user } = await page(dictation);
  expect(screen.getByText("Loading word list…")).toBeTruthy();
  expect(screen.queryByText(/No terms yet/)).toBeNull();
  await user.click(select());
  dictation.failNext("Read refused.");
  await user.click(await screen.findByRole("option", { name: "Example" }));
  expect(await screen.findByText("Read refused.")).toBeTruthy();
  expect(screen.queryByText(/No terms yet/)).toBeNull();
  await user.click(button("Try again"));
  expect(await screen.findByRole("button", { name: "Add term" })).toBeTruthy();
});

test("a late success cannot close a newer edit", async () => {
  const { dictation, user } = await page();
  const pending = deferred<Outcome<WordListTerm>>();
  vi.spyOn(dictation, "addTerm").mockReturnValueOnce(pending.promise);
  await user.click(button("Add term"));
  change("Term", "Pending");
  await user.click(button("Save"));
  await user.keyboard("{Escape}");
  await user.click(button("Edit Whaleshark"));
  await act(async () => pending.resolve(ok({ id: "p", term: "Pending", heardAs: [], updated: 1 })));
  expect(input("Term").value).toBe("Whaleshark");
});

test.each(["Add term", "Edit Whaleshark"])(
  "reopening %s cannot repeat an outstanding save",
  async (name) => {
    const { user, dictation } = await page();
    const pending = deferred<Outcome<WordListTerm>>();
    const write = vi
      .spyOn(dictation, name === "Add term" ? "addTerm" : "updateTerm")
      .mockReturnValueOnce(pending.promise);
    await user.click(button(name));
    change("Term", "Pending");
    await user.click(button("Save"));
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await user.keyboard("{Escape}");
    await user.click(button(name));
    change("Term", "Pending");
    await user.click(button("Save"));
    expect(write).toHaveBeenCalledOnce();
    expect(button("Save").hasAttribute("disabled")).toBe(true);
    await act(async () => pending.resolve(failed("Try later")));
    expect(button("Save").hasAttribute("disabled")).toBe(false);
  },
);

test("a lost write is reported beside the refreshed list after reconnect", async () => {
  const connected = (id: number) => connectedState(id, "0.0.0", ["dictation"]);
  const fake = fakeServer(connected(1));
  const dictation = createDictationServerSource(fake.server);
  const { user } = renderApp({ dictation });
  act(() => openSettings("word-list"));
  async function load(connection: number) {
    await waitFor(() => expect(fake.waiting()).toContain("dictation.subscribe"));
    await act(async () =>
      fake.replyTo("dictation.subscribe", {
        outcome: "result",
        connection,
        result: sampleDictation(),
      }),
    );
    await act(async () =>
      fake.replyTo("dictation.wordList", {
        outcome: "result",
        connection,
        result: { project: null, terms: [], limit: 500 },
      }),
    );
    expect(await screen.findByText("Personal (0 of 500)")).toBeTruthy();
  }
  await load(1);
  await user.click(button("Add term"));
  change("Term", "New");
  await user.click(button("Save"));
  act(() => fake.setState(connected(2)));
  await act(async () =>
    fake.replyTo("dictation.addTerm", { outcome: "failure", reason: "connection_lost" }),
  );
  await load(2);
  expect(screen.getByText(appFailures.connection_lost)).toBeTruthy();
  dictation.close();
});

test("the default filter is empty and a missing match does not look like an empty list", async () => {
  await page();
  expect(input("Filter terms").value).toBe("");
  expect(screen.getAllByRole("row")).toHaveLength(13);
  change("Filter terms", "no such spelling");
  expect(screen.getByText("No matching terms.")).toBeTruthy();
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByText("Personal (12 of 500)")).toBeTruthy();
});

test("a stale route cannot select a project on its replacement", async () => {
  const { dictation } = await page();
  const read = vi.spyOn(dictation, "wordList");
  act(() => openWordList("local", "p", "old"));
  expect(select().textContent).toBe("Personal");
  expect(read).not.toHaveBeenCalledWith("p");
  act(() => openWordList("local", "p", undefined));
  expect(await screen.findByText("Example (0 of 500)")).toBeTruthy();
  expect(read).toHaveBeenCalledWith("p");
});

test("the connection Settings apply to supplies the default Personal list and limits project options", async () => {
  const workspace = createWorkspace({});
  const { user } = renderApp({ workspace });
  await machinesConnected(workspace.source, 2);
  const remote = "000000000001";
  const projects = workspace.source.getState()!.projects;
  const names = projects.filter((p) => p.machine === remote).map((p) => p.name);
  expect(projects.length).toBeGreaterThan(names.length);
  const read = vi.spyOn(workspace.tools.get(remote)!.dictation, "wordList");
  act(() => openSettings("word-list"));
  await user.click(await screen.findByRole("combobox", { name: "Applies to" }));
  await user.click(await screen.findByRole("option", { name: "build-linux" }));
  expect(await screen.findByText(/every dictation on build-linux/)).toBeTruthy();
  expect(read).toHaveBeenCalledExactlyOnceWith(null);
  await user.click(select());
  expect((await screen.findAllByRole("option")).map((option) => option.textContent)).toEqual([
    "Personal",
    ...names,
  ]);
});

test.each([
  ["heard_as_taken", "Another term uses this spelling"],
  ["unknown_method", "Update the server to use word lists."],
])("a write explains %s even when the server message differs", async (code, message) => {
  const { user, dictation } = await page();
  vi.spyOn(dictation, "addTerm").mockResolvedValueOnce(failed("opaque", code));
  await user.click(button("Add term"));
  change("Term", "New");
  await user.click(button("Save"));
  expect(screen.getByRole("alert").textContent).toBe(message);
});

test("paste replaces just the selection and only the conflicting spelling gets an error on Save", async () => {
  const { user, dictation } = await page();
  const write = vi.spyOn(dictation, "addTerm");
  await user.click(button("Add term"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(input("Term").getAttribute("aria-invalid")).toBe("false");
  change("Term", "alpha");
  await user.click(button("Add spelling"));
  await user.click(button("Add spelling"));
  const [first, second] = screen.getAllByRole<HTMLInputElement>("textbox", { name: "Heard as" });
  await user.click(first!);
  await user.paste("Alpha");
  await user.click(second!);
  await user.paste("beXXta");
  second!.setSelectionRange(2, 4);
  expect(fireEvent.paste(second!, { clipboardData: { getData: () => "t\na" } })).toBe(false);
  expect(second!.value).toBe("bet\u2028ata");
  expect(screen.queryByRole("alert")).toBeNull();
  await user.click(button("Save"));
  expect(write).not.toHaveBeenCalled();
  expect(document.getElementById(first!.getAttribute("aria-describedby")!)?.textContent).toMatch(
    /differs from the term/,
  );
  expect(screen.getAllByRole("alert").map((node) => node.textContent)).toHaveLength(2);
  expect(document.getElementById(second!.getAttribute("aria-describedby")!)?.textContent).toMatch(
    /control characters/,
  );
  fireEvent.change(second!, { target: { value: "other" } });
  expect(second!.hasAttribute("aria-describedby")).toBe(false);
  expect(first!.getAttribute("aria-invalid")).toBe("true");
  expect(input("Term").getAttribute("aria-invalid")).toBe("false");
});

test("saving a missing entry refreshes the open list", async () => {
  const dictation = mock();
  const list = dictation.wordList(null);
  const refresh = vi.spyOn(list, "refresh");
  vi.spyOn(dictation, "wordList").mockReturnValue(list);
  vi.spyOn(dictation, "updateTerm").mockResolvedValueOnce(failed("gone", "not_found"));
  const { user } = await page(dictation);
  await user.click(button("Edit Whaleshark"));
  await user.click(button("Save"));
  expect(refresh).toHaveBeenCalledOnce();
  expect(screen.getByRole("alert").textContent).toBe("gone");
});

test("two saves in the same turn reserve a single write on one source", () => {
  const source = mock();
  const { result } = renderHook(() => useTermWrite(null), {
    wrapper: ({ children }) => <DictationProvider source={source}>{children}</DictationProvider>,
  });
  act(() => {
    expect(result.current.begin()).toBe(true);
    expect(result.current.begin()).toBe(false);
  });
  expect(result.current.pending).toBe(true);
  act(() => result.current.finish(null));
  expect(result.current.pending).toBe(false);
});

test("a write error stays on its own list and can be dismissed", async () => {
  const { user, dictation } = await page();
  await user.click(button("Add term"));
  change("Term", "Pending");
  dictation.failNext("Declined");
  await user.click(button("Save"));
  await user.keyboard("{Escape}");
  expect(screen.getByText("Declined")).toBeTruthy();
  await user.click(select());
  await user.click(await screen.findByRole("option", { name: "Example" }));
  expect(screen.queryByText("Declined")).toBeNull();
  await user.click(select());
  await user.click(await screen.findByRole("option", { name: "Personal" }));
  await user.click(button("Dismiss"));
  expect(screen.queryByText("Declined")).toBeNull();
});
