import { act, fireEvent, screen, within } from "@testing-library/react";
import {
  maxFindQueryLength,
  type FilesFindResult,
  type SessionsCommandsResult,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { failed, ok, type Outcome } from "../sessions/project-actions";
import { agentWith, deferred, openSession, startApp } from "../test/agents";
import { session } from "../test/sessions";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const type = (value: string, caret = value.length) => {
  field().focus();
  fireEvent.change(field(), { target: { value, selectionStart: caret, selectionEnd: caret } });
};
const commands = (...names: string[]) =>
  ok({
    known: true,
    commands: names.map((name) => ({ name, hint: "<text>\u200d", description: "Repeat \u202e" })),
  });
const files = (...paths: string[]) => ok({ paths, complete: true });
const selected = () => document.getElementById(field().getAttribute("aria-activedescendant")!);
const start = () => startApp({ sessions: [session("a"), session("b")] });

test("only the initial slash opens Commands, filters in two stable groups, and picks the original name", async () => {
  const { source, user } = start();
  const ask = vi
    .spyOn(source, "listCommands")
    .mockResolvedValue(commands("deci", "EC\u200bho", "unrelated", "echo", "leCture"));
  await openSession();
  type(" /");
  type("inside/a");
  expect(ask).not.toHaveBeenCalled();
  type("/");
  const box = screen.getByRole("combobox", { name: "Message" });
  const list = screen.getByRole("listbox", { name: "Commands" });
  expect(box.getAttribute("aria-expanded")).toBe("true");
  expect(box.getAttribute("aria-controls")).toBe(list.id);
  expect(await within(list).findAllByRole("option")).toHaveLength(5);
  type("/ec");
  expect(ask).toHaveBeenCalledExactlyOnceWith("a");
  const rows = within(list).getAllByRole("option");
  expect(rows.map((row) => row.querySelector(".font-code")?.textContent)).toEqual([
    "/EC\u200bho",
    "/echo",
    "/deci",
    "/leCture",
  ]);
  expect(rows[0]!.querySelectorAll("[data-hidden-character]")).toHaveLength(3);
  expect(selected()).toBe(rows[0]);
  await user.keyboard("{ArrowDown}");
  expect(selected()).toBe(rows[1]);
  await user.keyboard("{ArrowUp}{Enter}");
  expect(field().value).toBe("/EC\u200bho ");
  expect(field().selectionStart).toBe(field().value.length);
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
  await user.keyboard("hi{Enter}");
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/EC\u200bho hi", "start");
});

test("shows 50 commands, closes on Escape, caret exit and blur and sends with no choice", async () => {
  const { source, user } = start();
  const ask = vi
    .spyOn(source, "listCommands")
    .mockResolvedValue(commands(...Array.from({ length: 52 }, (_, i) => String(i))));
  await openSession();
  type("/");
  expect(await screen.findAllByRole("option")).toHaveLength(50);
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  type("/1 x", 2);
  await screen.findAllByRole("option");
  await user.keyboard("{ArrowRight}");
  expect(screen.queryByRole("listbox")).toBeNull();
  type("/2");
  await screen.findAllByRole("option");
  act(() => field().blur());
  expect(screen.queryByRole("listbox")).toBeNull();
  type("/zzz");
  await screen.findByText("No command matches.");
  await user.keyboard("{Enter}");
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/zzz", "start");
  expect(ask).toHaveBeenCalledTimes(4);
});

test("each opening asks again, ignores an older reply and shows unknown commands and failures", async () => {
  const { source, user } = start();
  const old = deferred<Outcome<SessionsCommandsResult>>();
  vi.spyOn(source, "listCommands")
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(ok({ known: false, commands: [] }))
    .mockResolvedValue(failed("Cannot list commands"));
  await openSession();
  type("/");
  expect(screen.getByText("Loading…")).toBeTruthy();
  await user.keyboard("{Escape}");
  type("/e");
  await screen.findByText("Commands are listed once the agent has started.");
  await act(async () => old.resolve(commands("stale")));
  expect(screen.queryByRole("option")).toBeNull();
  await user.keyboard("{Escape}");
  type("/ec");
  await screen.findByText("Cannot list commands");
});

test("New session uses the chosen project for files and has no commands", async () => {
  const { source, user } = start();
  const ask = vi.spyOn(source, "listCommands");
  const find = vi.spyOn(source, "findFiles").mockResolvedValue(files("My Notes/plan.md"));
  await screen.findByRole("button", { name: /^Add (files|a saved prompt)/ });
  type("/");
  expect(ask).not.toHaveBeenCalled();
  type("@pl");
  await user.click(await screen.findByRole("option", { name: /plan.md/ }));
  expect(find).toHaveBeenCalledExactlyOnceWith({ project: "p1" }, "pl");
  expect(field().value).toBe('@"My Notes/plan.md" ');
  expect(document.activeElement).toBe(field());
});

test("without commands a slash sends as text and a mention still works after white space", async () => {
  const { source, user } = startApp({
    sessions: [session("a")],
    agents: [agentWith("sample-ready", {})],
  });
  const ask = vi.spyOn(source, "listCommands");
  const find = vi
    .spyOn(source, "findFiles")
    .mockResolvedValue(ok({ paths: ["ab\u202e/c\u200bd", "two"], complete: false }));
  await openSession();
  type("/test");
  await user.keyboard("{Enter}");
  expect(ask).not.toHaveBeenCalled();
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "/test", "start");
  type("email@domain");
  expect(find).not.toHaveBeenCalled();
  type("see\n@c tail", 6);
  const list = screen.getByRole("listbox", { name: "Files" });
  await within(list).findByText("Not every file was searched.");
  expect(selected()?.querySelectorAll("[data-hidden-character]")).toHaveLength(2);
  expect(find).toHaveBeenCalledExactlyOnceWith({ session: "a" }, "c");
  await user.keyboard("{ArrowDown}{Tab}");
  expect(field().value).toBe("see\n@two  tail");
  expect(field().selectionStart).toBe(9);
});

test("one file search runs at a time and only the newest result is drawn", async () => {
  const { source } = start();
  const old = deferred<Outcome<FilesFindResult>>();
  const latest = deferred<Outcome<FilesFindResult>>();
  const find = vi
    .spyOn(source, "findFiles")
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(latest.promise)
    .mockResolvedValueOnce(failed("Search timed out"))
    .mockResolvedValue(files());
  await openSession();
  type("@");
  type("@a");
  type("@ab");
  type("@abc");
  expect(find).toHaveBeenCalledExactlyOnceWith({ session: "a" }, "");
  await act(async () => old.resolve(files("wrong")));
  expect(find).toHaveBeenCalledTimes(2);
  expect(find).toHaveBeenLastCalledWith({ session: "a" }, "abc");
  expect(screen.queryByRole("option")).toBeNull();
  await act(async () => latest.resolve(files(...Array.from({ length: 51 }, (_, i) => `abc${i}`))));
  expect(screen.getAllByRole("option")).toHaveLength(50);
  type("@abcd");
  expect(screen.queryByRole("option")).toBeNull();
  await screen.findByText("Search timed out");
  type("@none");
  await screen.findByText("No file matches.");
  type("@" + "a".repeat(maxFindQueryLength + 1));
  expect(find).toHaveBeenCalledTimes(4);
});

test("a closed search cannot reopen in another session or launch a waiting query", async () => {
  const { source } = start();
  const old = deferred<Outcome<FilesFindResult>>();
  const find = vi.spyOn(source, "findFiles").mockReturnValue(old.promise);
  await openSession();
  type("@");
  type("@a");
  await openSession("b");
  await act(async () => old.resolve(files("wrong")));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(find).toHaveBeenCalledTimes(1);
});

test("extending a selection beyond the command closes its list even when the start stays put", async () => {
  const { source } = start();
  vi.spyOn(source, "listCommands").mockResolvedValue(commands("echo"));
  await openSession();
  type("/echo rest", 5);
  await screen.findByRole("option");
  field().setSelectionRange(5, 10);
  fireEvent.select(field());
  expect(screen.queryByRole("listbox")).toBeNull();
});

test.each([0, 1])(
  "a mention fits the field exactly or leaves the original text intact (%i extra units)",
  async (extra) => {
    const { source } = start();
    vi.spyOn(source, "findFiles").mockResolvedValue(files("file.txt"));
    await openSession();
    const suffix = " " + "x".repeat(field().maxLength - "@file.txt  ".length + extra);
    type("@" + suffix, 1);
    await screen.findByRole("option");
    fireEvent.keyDown(field(), { key: "Enter" });
    expect(field().value.length).toBeLessThanOrEqual(field().maxLength);
    expect(field().value).toBe((extra ? "@" : "@file.txt ") + suffix);
    expect(source.send).not.toHaveBeenCalled();
  },
);

test("a new agent replaces slash results and ignores late answers for the same session", async () => {
  const { source } = startApp({
    sessions: [session("a", { agent: "one" })],
    agents: ["one", "two", "three"].map((id) => agentWith(id, { commands: true })),
  });
  const pending = deferred<Outcome<SessionsCommandsResult>>();
  const ask = vi
    .spyOn(source, "listCommands")
    .mockResolvedValueOnce(commands("before"))
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(commands("after"));
  await openSession();
  type("/");
  await screen.findByText("/before");
  act(() => source.put({ sessions: [session("a", { agent: "one", model: "another" })] }));
  expect(ask).toHaveBeenCalledOnce();
  act(() => source.put({ sessions: [session("a", { agent: "two" })] }));
  expect(screen.queryByText("/before")).toBeNull();
  act(() => source.put({ sessions: [session("a", { agent: "three" })] }));
  await screen.findByText("/after");
  await act(async () => pending.resolve(commands("late")));
  expect(screen.queryByText("/late")).toBeNull();
  expect(screen.getByText("/after")).toBeTruthy();
  expect(field().value).toBe("/");
  expect(ask).toHaveBeenCalledTimes(3);
});

test("a long command description keeps to two lines, in the muted colour, and gives the rest on hover", async () => {
  const { source } = start();
  const long = "Installs and drives a tool. ".repeat(20).trim();
  vi.spyOn(source, "listCommands").mockResolvedValue(
    ok({ known: true, commands: [{ name: "tool", hint: null, description: long }] }),
  );
  await openSession();
  type("/");
  const [row] = await within(screen.getByRole("listbox", { name: "Commands" })).findAllByRole(
    "option",
  );
  const description = row!.querySelector("div")!;
  expect(description.className).toContain("line-clamp-2");
  expect(description.className).toContain("text-muted");
  expect(description.title).toBe(long);
});
